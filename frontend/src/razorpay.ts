import type { PaymentOrderSession, VerifyPaymentPayload } from './types';

interface RazorpaySuccessResponse {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
}

interface RazorpayFailureResponse {
  error?: {
    description?: string;
    reason?: string;
  };
}

interface RazorpayInstance {
  on: (event: string, callback: (resp: RazorpayFailureResponse) => void) => void;
  open: () => void;
}

interface RazorpayConstructor {
  new (options: Record<string, unknown>): RazorpayInstance;
}

declare global {
  interface Window {
    Razorpay?: RazorpayConstructor;
  }
}

let scriptPromise: Promise<RazorpayConstructor> | null = null;

export function loadRazorpayCheckout(): Promise<RazorpayConstructor> {
  if (window.Razorpay) {
    return Promise.resolve(window.Razorpay);
  }
  if (scriptPromise) {
    return scriptPromise;
  }
  scriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => {
      if (window.Razorpay) {
        resolve(window.Razorpay);
      } else {
        scriptPromise = null;
        reject(new Error('Razorpay Checkout failed to initialize'));
      }
    };
    script.onerror = () => {
      scriptPromise = null;
      reject(new Error('Unable to load Razorpay Checkout script. Check your internet connection.'));
    };
    document.body.appendChild(script);
  });
  return scriptPromise;
}

export async function openRazorpayCheckout(
  session: PaymentOrderSession,
  studentCredential: string,
): Promise<VerifyPaymentPayload> {
  const Razorpay = await loadRazorpayCheckout();
  if (!session.key_id) {
    throw new Error('Razorpay key ID is missing');
  }

  return new Promise<VerifyPaymentPayload>((resolve, reject) => {
    let settled = false;
    const instance = new Razorpay({
      key: session.key_id,
      amount: session.amount,
      currency: session.currency,
      name: session.merchant_name,
      description: session.description,
      order_id: session.gateway_order_id,
      prefill: {
        name: studentCredential,
      },
      notes: {
        campus_order_id: session.order_id,
      },
      theme: {
        color: '#FC8019',
      },
      config: {
        display: {
          blocks: {
            upi: {
              name: 'Pay via UPI (Google Pay, PhonePe, Paytm, BHIM)',
              instruments: [{ method: 'upi' }],
            },
          },
          sequence: ['block.upi'],
          preferences: {
            show_default_blocks: true,
          },
        },
      },
      handler: (response: RazorpaySuccessResponse) => {
        if (settled) return;
        settled = true;
        resolve({
          gateway_order_id: response.razorpay_order_id,
          payment_id: response.razorpay_payment_id,
          signature: response.razorpay_signature,
        });
      },
      modal: {
        ondismiss: () => {
          if (settled) return;
          settled = true;
          reject(new Error('Payment cancelled before completion'));
        },
      },
    });

    instance.on('payment.failed', (failure: RazorpayFailureResponse) => {
      if (settled) return;
      settled = true;
      reject(new Error(failure.error?.description || failure.error?.reason || 'UPI payment failed'));
    });

    instance.open();
  });
}
