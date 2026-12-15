from __future__ import annotations

import hashlib
import math
import re
import unicodedata
from typing import Any

import numpy as np

# Rich culinary profiles ported from server/search.js for semantic intent retrieval.
DISH_PROFILES: dict[str, str] = {
    "chicken roll": "A spicy chicken wrap in flatbread. Savoury street food, grilled chicken, protein-rich, quick non-vegetarian snack or lunch.",
    "masala dosa": "A South Indian breakfast of a crispy fermented rice and lentil crepe with spiced potato, served with chutney and sambar. Savoury vegetarian meal.",
    "paneer roll": "A vegetarian Indian wrap filled with paneer cottage cheese, spices and vegetables. Protein-rich, savoury street food, quick snack or lunch.",
    "veg sandwich": "A light vegetarian snack made with bread and vegetables. A quick, fresh lunch or evening bite.",
    "veg fried rice": "Indo-Chinese rice stir-fried with vegetables. A savoury, filling vegetarian lunch or dinner.",
    "fried rice": "Indo-Chinese rice stir-fried with vegetables. A savoury, filling vegetarian lunch or dinner.",
    "samosa": "A crisp, savoury Indian pastry filled with spiced potato and peas. A vegetarian teatime and evening snack, often eaten with chai.",
    "lime juice": "A refreshing lime and lemon drink. Cool, tangy, hydrating beverage for a hot day.",
    "tea": "Indian chai, a warm spiced tea drink. A comforting beverage and classic pairing for an evening snack.",
    "cold coffee": "Chilled creamy iced coffee beverage. Sweet refreshing caffeinated drink for warm afternoons.",
    "veg puff": "Flaky baked puff pastry stuffed with spiced mixed vegetables. Quick bakery teatime snack.",
    "chilli parotta": "South Indian shredded flatbread tossed with spicy Indo-Chinese sauce, onions, and capsicum. Filling meal.",
    "filter coffee": "Traditional South Indian brewed milk coffee. Aromatic hot morning or evening beverage.",
    "veg biryani": "Fragrant basmati rice cooked with mixed vegetables and aromatic Indian spices. Hearty lunch or dinner meal.",
    "chole bhature": "Spiced chickpea curry served with fluffy fried Indian bread. Rich filling North Indian meal.",
    "chicken biryani": "Fragrant basmati rice layered with spiced tender chicken and herbs. Signature hearty non-vegetarian meal.",
    "egg fried rice": "Wok-tossed Indo-Chinese rice with scrambled egg, spring onion, and soy spices. Quick non-vegetarian meal.",
    "egg puff": "Crispy bakery puff pastry stuffed with spiced masala boiled egg. Popular campus tea-time non-veg snack.",
    "chicken sandwich": "Grilled sandwich packed with seasoned shredded chicken and herbs. Protein-rich non-vegetarian snack.",
    "pepper chicken noodles": "Stir-fried Hakka noodles tossed with crushed black pepper chicken and veggies. Spicy non-veg meal.",
}

SYNONYM_EXPANSIONS: dict[str, str] = {
    "chai": "tea filter coffee hot drink",
    "coffee": "cold coffee filter coffee caffeine beverage",
    "breakfast": "masala dosa samosa tea filter coffee idli morning",
    "lunch": "fried rice veg biryani chilli parotta chole bhature meal",
    "dinner": "fried rice veg biryani chilli parotta meal",
    "snack": "samosa veg puff veg sandwich paneer roll teatime",
    "snacks": "samosa veg puff veg sandwich paneer roll teatime",
    "drink": "lime juice cold coffee tea filter coffee beverage",
    "drinks": "lime juice cold coffee tea filter coffee beverage",
    "beverage": "lime juice cold coffee tea filter coffee drink",
    "thirsty": "lime juice cold coffee refreshing hydrating cool",
    "refreshing": "lime juice cold coffee cool drink",
    "hungry": "veg biryani fried rice chole bhature masala dosa paneer roll",
    "quick": "samosa tea lime juice veg puff filter coffee",
    "spicy": "chilli parotta paneer roll veg biryani samosa",
    "crispy": "masala dosa samosa veg puff",
    "chinese": "fried rice veg fried rice chilli parotta",
    "south indian": "masala dosa filter coffee chilli parotta",
}

_EMBED_DIM = 256


def normalize_text(value: Any) -> str:
    text = unicodedata.normalize("NFD", str(value or ""))
    text = "".join(ch for ch in text if unicodedata.category(ch) != "Mn")
    text = re.sub(r"[^\w]+", " ", text.lower())
    return re.sub(r"\s+", " ", text).strip()


def tokenize(value: Any) -> list[str]:
    norm = normalize_text(value)
    return [tok for tok in norm.split(" ") if tok]


def infer_meal_category(query: str) -> str | None:
    text = f" {normalize_text(query)} "
    if re.search(r"\b(breakfast|brunch|morning)\b", text):
        return "Meals"
    if re.search(r"\b(snack|snacks|teatime|evening)\b", text) or " tea time " in text:
        return "Snacks"
    if re.search(r"\b(drink|drinks|juice|beverage|thirsty)\b", text):
        return "Drinks"
    if re.search(r"\b(lunch|dinner|meal|meals)\b", text):
        return "Meals"
    if re.search(r"\b(roll|rolls|wrap|wraps)\b", text):
        return "Rolls"
    return None


def menu_search_document(item: dict[str, Any]) -> str:
    name = normalize_text(item.get("name"))
    profile = DISH_PROFILES.get(name, f"{item.get('name', '')} {item.get('category', '')} campus food.")
    diet = "vegetarian veg plant based" if item.get("vegetarian", True) else "non vegetarian non veg"
    return f"{item.get('name', '')}. {profile} Category: {item.get('category', '')}. {diet}. Canteen: {item.get('canteen', '')}."


def _char_ngram_vector(text: str) -> np.ndarray:
    norm = normalize_text(text)
    tokens = norm.split(" ") if norm else []
    expanded = list(tokens)
    for tok in tokens:
        if tok in SYNONYM_EXPANSIONS:
            expanded.extend(SYNONYM_EXPANSIONS[tok].split(" "))
    augmented = " ".join(expanded)
    vec = np.zeros(_EMBED_DIM, dtype=np.float32)
    for tok in expanded:
        idx = int(hashlib.blake2b(f"w:{tok}".encode("utf-8"), digest_size=4).hexdigest(), 16) % _EMBED_DIM
        vec[idx] += 2.0
    padded = f" {augmented} "
    for i in range(max(0, len(padded) - 2)):
        tri = padded[i : i + 3]
        idx = int(hashlib.blake2b(f"c:{tri}".encode("utf-8"), digest_size=4).hexdigest(), 16) % _EMBED_DIM
        vec[idx] += 1.0
    norm_val = float(np.linalg.norm(vec))
    if norm_val > 0:
        vec /= norm_val
    return vec


def _bm25_scores(query_tokens: list[str], documents: list[str]) -> list[float]:
    tokenized_docs = [tokenize(doc) for doc in documents]
    avg_len = sum(len(toks) for toks in tokenized_docs) / max(len(tokenized_docs), 1)
    doc_freq: dict[str, int] = {}
    for toks in tokenized_docs:
        for tok in set(toks):
            doc_freq[tok] = doc_freq.get(tok, 0) + 1

    scores: list[float] = []
    n_docs = len(documents)
    for toks in tokenized_docs:
        freqs: dict[str, int] = {}
        for tok in toks:
            freqs[tok] = freqs.get(tok, 0) + 1
        score = 0.0
        for tok in query_tokens:
            freq = freqs.get(tok, 0)
            if not freq:
                continue
            df = doc_freq.get(tok, 0)
            idf = math.log(1.0 + (n_docs - df + 0.5) / (df + 0.5))
            score += idf * freq * 2.5 / (freq + 1.5 * (1.0 - 0.75 + 0.75 * len(toks) / max(avg_len, 1.0)))
        scores.append(score)
    return scores


def search_menu_items(query: str, items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    available = [item for item in items if item.get("available", True)]
    if not available:
        return []
    documents = [menu_search_document(item) for item in available]
    query_vec = _char_ngram_vector(query)
    doc_vecs = [_char_ngram_vector(doc) for doc in documents]
    query_tokens = tokenize(query)
    query_text = normalize_text(query)
    lexical_scores = _bm25_scores(query_tokens, documents)
    max_lexical = max(lexical_scores, default=0.0)
    intended_category = infer_meal_category(query)

    ranked: list[dict[str, Any]] = []
    for idx, item in enumerate(available):
        cos = float(np.dot(query_vec, doc_vecs[idx]))
        semantic_score = max(0.0, min(1.0, (cos + 1.0) / 2.0))
        lexical_score = (lexical_scores[idx] / max_lexical) if max_lexical > 0 else 0.0
        name = normalize_text(item.get("name"))
        name_tokens = tokenize(name)
        exact_name = (
            query_text == name
            or query_text in name
            or (1 <= len(query_tokens) <= 2 and all(tok in name_tokens for tok in query_tokens))
        )
        meal_intent_match = intended_category is not None and item.get("category") == intended_category
        score = (
            0.55 * semantic_score
            + 0.25 * lexical_score
            + 0.10 * float(exact_name)
            + 0.10 * float(meal_intent_match)
        )
        # Filter out clearly unrelated items when user searches a specific dish/ingredient.
        if not exact_name and not meal_intent_match and lexical_score == 0 and cos < 0.12:
            continue
        entry = {
            **item,
            "search_score": round(score, 4),
            "matched_by": "exact-name" if exact_name else "semantic-hybrid",
        }
        if meal_intent_match:
            entry["intent_match"] = intended_category
        ranked.append(entry)

    ranked.sort(
        key=lambda row: (
            row["matched_by"] == "exact-name",
            bool(row.get("intent_match")),
            row["search_score"],
        ),
        reverse=True,
    )
    return ranked
