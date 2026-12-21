import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { getIceServers } from '../api';
import { notifyBrowser, playNotificationChime } from '../notifications';
import type { CallAction, CallSignal } from '../types';

type Phase = 'calling' | 'incoming' | 'connecting' | 'active' | 'ended';
interface Call { orderId: string; callId: string; peerName: string; phase: Phase; detail?: string; startedAt?: number; listenOnly?: boolean }
interface VoiceCallApi { startCall: (orderId: string, peerName: string) => void; inCall: boolean }

const RING_TIMEOUT_MS = 35_000;
const CONNECT_TIMEOUT_MS = 20_000;
const VoiceCallContext = createContext<VoiceCallApi>({ startCall: () => {}, inCall: false });
export const useVoiceCall = () => useContext(VoiceCallContext);

interface Props {
  token: string;
  sendSignal: (signal: { order_id: string; call_id: string; action: CallAction; payload?: unknown }) => boolean;
  signalHandlerRef: RefObject<((signal: CallSignal) => void) | null>;
  children: ReactNode;
}

async function openMicrophone(): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('Calls need microphone access, which browsers only allow on HTTPS or localhost.');
  }
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (err) {
    const name = err instanceof DOMException ? err.name : '';
    if (name === 'NotAllowedError') throw new Error('Microphone access is blocked. Allow it in your browser settings to call.');
    if (name === 'NotFoundError') throw new Error('No microphone was found on this device.');
    throw new Error('Could not open the microphone.');
  }
}

export default function VoiceCallProvider({ token, sendSignal, signalHandlerRef, children }: Props) {
  const [call, setCall] = useState<Call | null>(null);
  const [muted, setMuted] = useState(false);
  const [, setTick] = useState(0);
  // Signals arrive outside React's render cycle, so the ref is the source of truth.
  const callRef = useRef<Call | null>(null);
  const peerRef = useRef<RTCPeerConnection | null>(null);
  const micRef = useRef<MediaStream | null>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const timerRef = useRef(0);

  const update = useCallback((next: Call | null) => {
    callRef.current = next;
    setCall(next);
  }, []);

  const signal = useCallback((action: CallAction, payload?: unknown) => {
    const current = callRef.current;
    return current ? sendSignal({ order_id: current.orderId, call_id: current.callId, action, payload }) : false;
  }, [sendSignal]);

  const releaseMedia = useCallback(() => {
    window.clearTimeout(timerRef.current);
    peerRef.current?.close();
    peerRef.current = null;
    micRef.current?.getTracks().forEach((track) => track.stop());
    micRef.current = null;
    pendingIceRef.current = [];
    if (audioRef.current) audioRef.current.srcObject = null;
    setMuted(false);
  }, []);

  const finish = useCallback((detail: string, tellPeer?: CallAction) => {
    const current = callRef.current;
    if (!current || current.phase === 'ended') return;
    if (tellPeer) signal(tellPeer);
    releaseMedia();
    const ended: Call = { ...current, phase: 'ended', detail };
    update(ended);
    timerRef.current = window.setTimeout(() => { if (callRef.current === ended) update(null); }, 6000);
  }, [releaseMedia, signal, update]);

  const expireAfter = useCallback((ms: number, detail: string, tellPeer?: CallAction) => {
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => finish(detail, tellPeer), ms);
  }, [finish]);

  const isCurrent = (callId: string) => callRef.current?.callId === callId && callRef.current.phase !== 'ended';

  /** Opens the mic for this call, falling back to listen-only when no mic is available. */
  const attachMicrophone = useCallback(async (callId: string, _onFailure?: CallAction): Promise<'mic' | 'listen_only' | null> => {
    try {
      const stream = await openMicrophone();
      if (!isCurrent(callId)) {
        stream.getTracks().forEach((track) => track.stop());
        return null;
      }
      micRef.current = stream;
      return 'mic';
    } catch {
      if (!isCurrent(callId)) return null;
      return 'listen_only';
    }
  }, []);

  const createPeer = useCallback(async (callId: string): Promise<RTCPeerConnection | null> => {
    const { ice_servers } = await getIceServers(token);
    if (!isCurrent(callId)) return null;
    const peer = new RTCPeerConnection({ iceServers: ice_servers });
    peerRef.current = peer;
    if (micRef.current) {
      for (const track of micRef.current.getTracks()) peer.addTrack(track, micRef.current);
    } else if (typeof peer.addTransceiver === 'function') {
      peer.addTransceiver('audio', { direction: 'recvonly' });
    }
    peer.onicecandidate = ({ candidate }) => { if (candidate && isCurrent(callId)) signal('ice', candidate.toJSON()); };
    peer.ontrack = ({ streams }) => {
      if (!audioRef.current) return;
      audioRef.current.srcObject = streams[0];
      void audioRef.current.play().catch(() => {});
    };
    peer.onconnectionstatechange = () => {
      if (!isCurrent(callId) || !callRef.current) return;
      if (peer.connectionState === 'connected' && callRef.current.phase !== 'active') {
        window.clearTimeout(timerRef.current);
        update({ ...callRef.current, phase: 'active', startedAt: Date.now() });
      } else if (peer.connectionState === 'failed') {
        finish('The call dropped. Check your connection and try again.', 'end');
      }
    };
    return peer;
  }, [finish, signal, token, update]);

  const applyRemote = useCallback(async (peer: RTCPeerConnection, description: RTCSessionDescriptionInit) => {
    await peer.setRemoteDescription(description);
    for (const candidate of pendingIceRef.current.splice(0)) await peer.addIceCandidate(candidate);
  }, []);

  const startCall = useCallback((orderId: string, peerName: string) => {
    if (callRef.current && callRef.current.phase !== 'ended') return;
    window.clearTimeout(timerRef.current);
    const callId = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    update({ orderId, callId, peerName, phase: 'calling' });
    void attachMicrophone(callId).then((audioMode) => {
      if (!audioMode) return;
      if (audioMode === 'listen_only' && callRef.current && callRef.current.callId === callId) {
        update({ ...callRef.current, listenOnly: true });
      }
      if (!signal('invite')) finish('Live connection is unavailable. Wait for it to reconnect and try again.');
      else expireAfter(RING_TIMEOUT_MS, `${peerName} did not answer.`, 'end');
    });
  }, [attachMicrophone, expireAfter, finish, signal, update]);

  const answerCall = useCallback(async () => {
    const current = callRef.current;
    if (current?.phase !== 'incoming') return;
    update({ ...current, phase: 'connecting' });
    window.clearTimeout(timerRef.current);
    const audioMode = await attachMicrophone(current.callId, 'reject');
    if (!audioMode) return;
    if (audioMode === 'listen_only' && callRef.current) {
      update({ ...callRef.current, listenOnly: true });
    }
    signal('accept');
    expireAfter(CONNECT_TIMEOUT_MS, 'Could not connect the audio. This network may block direct calls.', 'end');
  }, [attachMicrophone, expireAfter, signal, update]);

  const onSignal = useCallback(async (message: CallSignal) => {
    const current = callRef.current;
    if (message.action === 'invite') {
      if (current && current.phase !== 'ended') {
        if (current.callId !== message.call_id) sendSignal({ order_id: message.order_id, call_id: message.call_id, action: 'busy' });
        return;
      }
      const peerName = message.from_name ?? 'Campus Connect';
      update({ orderId: message.order_id, callId: message.call_id, peerName, phase: 'incoming' });
      notifyBrowser('Incoming call', `${peerName} is calling about order #${message.order_id}`);
      expireAfter(RING_TIMEOUT_MS + 5000, 'Missed call.');
      return;
    }
    if (!current || current.callId !== message.call_id || current.phase === 'ended') return;

    switch (message.action) {
      case 'accept': {
        if (current.phase !== 'calling') return;
        update({ ...current, phase: 'connecting' });
        expireAfter(CONNECT_TIMEOUT_MS, 'Could not connect the audio. This network may block direct calls.', 'end');
        const peer = await createPeer(current.callId);
        if (!peer) return;
        await peer.setLocalDescription(await peer.createOffer());
        signal('offer', peer.localDescription?.toJSON());
        return;
      }
      case 'offer': {
        if (current.phase !== 'connecting' || peerRef.current) return;
        const peer = await createPeer(current.callId);
        if (!peer) return;
        await applyRemote(peer, message.payload as RTCSessionDescriptionInit);
        await peer.setLocalDescription(await peer.createAnswer());
        signal('answer', peer.localDescription?.toJSON());
        return;
      }
      case 'answer':
        if (peerRef.current) await applyRemote(peerRef.current, message.payload as RTCSessionDescriptionInit);
        return;
      case 'ice': {
        const candidate = message.payload as RTCIceCandidateInit;
        if (peerRef.current?.remoteDescription) await peerRef.current.addIceCandidate(candidate);
        else pendingIceRef.current.push(candidate);
        return;
      }
      case 'handled':
        if (current.phase === 'incoming') { releaseMedia(); update(null); }
        return;
      case 'reject': finish(`${current.peerName} declined the call.`); return;
      case 'busy': finish(`${current.peerName} is on another call.`); return;
      case 'end': finish(current.phase === 'incoming' ? 'Missed call.' : 'Call ended.'); return;
      case 'unavailable': finish(message.detail ?? 'This call is not available.'); return;
    }
  }, [applyRemote, createPeer, expireAfter, finish, releaseMedia, sendSignal, signal, update]);

  useEffect(() => {
    signalHandlerRef.current = (message) => {
      onSignal(message).catch(() => finish('Could not set up the call. Try again.', 'end'));
    };
    return () => { signalHandlerRef.current = null; };
  }, [finish, onSignal, signalHandlerRef]);

  const hangUpRef = useRef(() => {});
  hangUpRef.current = () => {
    if (callRef.current && callRef.current.phase !== 'ended') signal(callRef.current.phase === 'incoming' ? 'reject' : 'end');
    releaseMedia();
    callRef.current = null;
  };
  useEffect(() => {
    const hangUp = () => hangUpRef.current();
    window.addEventListener('pagehide', hangUp);
    return () => { window.removeEventListener('pagehide', hangUp); hangUp(); };
  }, []);

  useEffect(() => {
    if (call?.phase !== 'incoming') return;
    playNotificationChime('alert');
    const ring = window.setInterval(() => playNotificationChime('alert'), 1800);
    return () => window.clearInterval(ring);
  }, [call?.phase]);

  useEffect(() => {
    if (call?.phase !== 'active') return;
    const clock = window.setInterval(() => setTick((n) => n + 1), 1000);
    return () => window.clearInterval(clock);
  }, [call?.phase]);

  function toggleMute() {
    const next = !muted;
    micRef.current?.getAudioTracks().forEach((track) => { track.enabled = !next; });
    setMuted(next);
  }

  const inCall = Boolean(call && call.phase !== 'ended');
  const value = useMemo(() => ({ startCall, inCall }), [startCall, inCall]);
  const seconds = call?.startedAt ? Math.floor((Date.now() - call.startedAt) / 1000) : 0;
  const status = !call ? '' : {
    calling: call.listenOnly ? 'Ringing… (listen-only, no mic)' : 'Ringing…',
    incoming: `Incoming call · Order #${call.orderId}`,
    connecting: call.listenOnly ? 'Connecting… (listen-only, no mic)' : 'Connecting…',
    active: `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}${call.listenOnly ? ' · Listen-only' : ''}`,
    ended: call.detail ?? 'Call ended.',
  }[call.phase];

  return (
    <VoiceCallContext.Provider value={value}>
      {children}
      <audio ref={audioRef} autoPlay />
      {call && (
        <section
          role={call.phase === 'incoming' ? 'alertdialog' : 'region'}
          aria-label={`Voice call with ${call.peerName}`}
          className="fixed bottom-5 left-1/2 z-[70] w-[min(92vw,360px)] -translate-x-1/2 rounded-2xl bg-swiggy-ink p-4 text-white shadow-2xl"
        >
          <div className="text-sm font-extrabold">{call.peerName}</div>
          <div role="status" className="mt-0.5 text-xs font-semibold text-slate-300">{status}</div>
          <div className="mt-3 flex gap-2">
            {call.phase === 'incoming' && (
              <>
                <button type="button" onClick={() => void answerCall()} className="flex-1 rounded-xl bg-swiggy-green py-2.5 text-xs font-extrabold">Answer</button>
                <button type="button" onClick={() => finish('Call declined.', 'reject')} className="flex-1 rounded-xl bg-red-600 py-2.5 text-xs font-extrabold">Decline</button>
              </>
            )}
            {call.phase === 'active' && !call.listenOnly && (
              <button type="button" aria-pressed={muted} onClick={toggleMute} className="flex-1 rounded-xl bg-white/15 py-2.5 text-xs font-extrabold">{muted ? 'Unmute' : 'Mute'}</button>
            )}
            {(call.phase === 'calling' || call.phase === 'connecting' || call.phase === 'active') && (
              <button type="button" onClick={() => finish('Call ended.', 'end')} className="flex-1 rounded-xl bg-red-600 py-2.5 text-xs font-extrabold">Hang up</button>
            )}
            {call.phase === 'ended' && (
              <button type="button" onClick={() => update(null)} className="flex-1 rounded-xl bg-white/15 py-2.5 text-xs font-extrabold">Close</button>
            )}
          </div>
        </section>
      )}
    </VoiceCallContext.Provider>
  );
}
