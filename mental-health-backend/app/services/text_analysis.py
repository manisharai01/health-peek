"""
Free, CPU-light text analysis engine (no GPU, no paid API, ~10 MB RAM).

* Sentiment  – VADER (MIT licensed, built for social-media / chat text) extended with a
               mental-health domain lexicon, chat slang, Hinglish / Romanised-Hindi and
               Indic-script lexicons (all negation- and intensifier-aware).
* Emotions   – curated emotion lexicon (20 categories that the recommendation engine
               understands), token based, negation-aware, plus emoji emotions.
* Risk       – crisis / self-harm / hopelessness phrase detection in English, Hinglish
               and Hindi. Returns support resources (helplines) when risk is moderate+.

Everything here is synchronous and deterministic so it can run in worker threads.
"""

from __future__ import annotations

import math
import re
from functools import lru_cache
from typing import Dict, List, Optional, Tuple

import emoji as emoji_lib

try:  # vaderSentiment ships its lexicon inside the wheel - no downloads at runtime
    from vaderSentiment.vaderSentiment import SentimentIntensityAnalyzer
except Exception:  # pragma: no cover - only when the dependency is missing
    SentimentIntensityAnalyzer = None


# ─────────────────────────────────────────────────────────────────────────────
# Lexicon extensions for VADER (valence range -4 … +4)
# ─────────────────────────────────────────────────────────────────────────────

VADER_DOMAIN_UPDATES: Dict[str, float] = {
    # Mental-health vocabulary VADER under-weights or lacks
    "overwhelmed": -1.8, "overwhelming": -1.2, "burnout": -2.2, "burnt": -1.2,
    "anxious": -1.7, "anxiety": -1.7, "anxieties": -1.7, "panicking": -2.3,
    "afraid": -1.9, "triggered": -1.5, "insomnia": -1.6, "sleepless": -1.6,
    "exhausting": -1.6, "drained": -1.8, "worthless": -2.6, "hopeless": -2.6,
    "suicidal": -3.6, "selfharm": -3.4, "unmotivated": -1.6, "demotivated": -1.8,
    "lonely": -2.0, "loneliness": -2.0, "isolated": -1.6, "heartbreak": -2.6,
    "stressful": -1.8, "stressing": -1.6, "tensed": -1.6, "tension": -1.5,
    "dying": -1.6, "crying": -2.1, "cried": -2.0, "sobbing": -2.4,
    "relieved": 1.8, "grateful": 2.3, "blessed": 2.4, "proud": 2.1,
    "healing": 1.4, "therapy": 0.0, "therapist": 0.0, "meds": 0.0,
    # Chat slang (VADER treats several of these as stronger than they are in chat)
    "ok": 0.0, "okay": 0.0, "okk": 0.0, "okie": 0.2, "k": 0.0, "kk": 0.0, "fine": 0.4,
    "omg": 0.0, "bruh": 0.0, "fml": -2.4, "tysm": 2.4, "thnx": 1.6, "thanku": 1.8,
    "ikr": 0.6, "lit": 1.6, "goat": 1.5, "vibes": 0.8, "yay": 2.2, "yayy": 2.2,
    "noooo": -1.2, "ugh": -1.6, "meh": -0.6, "sigh": -1.0, "hmph": -0.8,
}

# Multi-word expressions VADER cannot score on its own. Matched on word boundaries; the
# valence is added to VADER's raw sum before normalisation.
PHRASE_VALENCE: List[Tuple[str, float]] = [
    ("feeling low", -2.0), ("feel low", -2.0), ("feeling down", -2.0), ("feel down", -2.0),
    ("feeling blue", -1.8), ("mood off", -1.8), ("mood is off", -1.8), ("not in the mood", -1.0),
    ("can't sleep", -1.6), ("cant sleep", -1.6), ("couldn't sleep", -1.6), ("couldnt sleep", -1.6),
    ("no one cares", -2.4), ("nobody cares", -2.4), ("no one understands", -2.0),
    ("nobody understands", -2.0), ("burnt out", -2.2), ("burned out", -2.2), ("fed up", -1.8),
    ("had enough", -1.6), ("so done", -1.2), ("give up", -1.6), ("giving up", -1.8),
    ("falling apart", -2.4), ("breaking down", -2.2), ("broke down", -2.2), ("lost interest", -1.6),
    ("on edge", -1.6), ("freaking out", -1.8), ("losing my mind", -2.0), ("hate myself", -2.8),
    ("let me down", -1.8), ("let down", -1.4), ("left out", -1.6), ("over the moon", 2.8),
    ("feeling great", 2.4), ("feel great", 2.4), ("feeling better", 1.8), ("feel better", 1.6),
    ("doing well", 1.6), ("doing great", 2.2), ("went well", 1.8), ("so proud", 2.4),
    ("can't wait", 1.8), ("cant wait", 1.8), ("looking forward", 1.8), ("made my day", 2.6),
    ("thank god", 1.4), ("not bad", 1.0),
    # Sarcasm / idioms the word-level lexicon reads the wrong way
    ("thanks for nothing", -2.6), ("thanks a lot for nothing", -2.6), ("yeah right", -1.0),
    # Affection, not sadness ("miss" alone is negative in VADER)
    ("miss you", 1.4), ("missed you", 1.2), ("miss u", 1.4),
    # Support VADER sees as neutral
    ("here for you", 1.6), ("always here", 1.0), ("call me anytime", 1.0), ("call me any time", 1.0),
]

# Mixed idioms that word-level scoring reads the wrong way ("not great not bad" is VADER -0.69).
# They are rewritten to their plain meaning before sentiment scoring (risk detection sees the original).
_IDIOM_REWRITES = [
    (re.compile(r"\b(?:not|neither) (?:great|good|amazing)\W+(?:(?:but )?not|nor) (?:bad|terrible|awful|horrible)\b"), "average"),
    (re.compile(r"\bnot (?:bad|terrible|awful)\W+(?:(?:but )?not|nor) (?:great|good|amazing)\b"), "average"),
    (re.compile(r"\bcould(?:'ve| have)? be(?:en)? better\b"), "not ideal"),
    (re.compile(r"\bcould(?:'ve| have)? be(?:en)? worse\b"), "okay"),
]


def _rewrite_idioms(text: str) -> str:
    lowered = text.lower()
    if not any(rx.search(lowered) for rx, _ in _IDIOM_REWRITES):
        return text
    for rx, plain in _IDIOM_REWRITES:
        lowered = rx.sub(plain, lowered)
    return lowered

# Emojis VADER does not score (its emoji descriptions lack lexicon words)
EMOJI_VALENCE: Dict[str, float] = {
    "🙏": 1.4, "💪": 1.6, "🥺": -0.8, "🫶": 2.2, "🤍": 1.8, "🫂": 1.8, "✨": 1.0,
    "🙌": 1.8, "👏": 1.6, "🔥": 1.2, "💯": 1.4, "🥳": 2.2, "🎉": 2.0, "😌": 1.2,
    "😮‍💨": -1.0, "😓": -1.4, "😔": -1.6, "😞": -1.8, "😩": -1.8, "😫": -1.8,
    "👍": 1.2, "🤩": 2.2, "💔": -2.6, "😡": -2.4, "🤬": -2.6, "😤": -1.4, "😥": -2.4,
    "🤢": -1.6, "🤮": -2.0, "😒": -1.2, "🙄": -1.0, "🤒": -1.2, "🤕": -1.4,
}

# ─────────────────────────────────────────────────────────────────────────────
# Hinglish / Romanised Hindi lexicon (valence -3 … +3)
# ─────────────────────────────────────────────────────────────────────────────

HINGLISH_VALENCE: Dict[str, float] = {
    # positive
    "khush": 2.0, "khushi": 2.0, "khus": 1.6, "mast": 1.8, "masti": 1.4, "badhiya": 2.0,
    "badiya": 2.0, "badhia": 2.0, "badia": 2.0, "zabardast": 2.5, "jabardast": 2.5,
    "shandar": 2.3, "shaandaar": 2.3, "shandaar": 2.3, "accha": 1.2, "acha": 1.2, "achha": 1.2,
    "achchha": 1.2, "acchi": 1.2, "achi": 1.2, "achhi": 1.2, "sahi": 0.9, "pyaar": 2.0,
    "pyar": 2.0, "pyaara": 2.0, "pyari": 2.0, "pyaari": 2.0, "shukriya": 1.8, "sukriya": 1.8,
    "dhanyavaad": 1.8, "dhanyawad": 1.8, "dhanyavad": 1.8, "waah": 2.0, "wah": 1.8,
    "maza": 1.8, "maja": 1.8, "mazaa": 1.8, "mazza": 1.8, "jhakaas": 2.3, "kamaal": 2.2,
    "sukoon": 2.0, "sukun": 2.0, "bindaas": 1.8, "behtareen": 2.5, "behtreen": 2.5,
    "khoobsurat": 2.0, "sundar": 1.8, "mubarak": 2.0, "badhai": 2.0, "umeed": 1.4,
    "himmat": 1.2, "khushnaseeb": 2.0, "aabhaar": 1.8, "shabash": 2.0, "dil khush": 2.6,
    "accha laga": 2.0, "acha laga": 2.0, "achha laga": 2.0, "maza aa gaya": 2.4,
    "maja aa gaya": 2.4, "bahut khushi": 2.6,
    # negative
    "bekar": -2.0, "bekaar": -2.0, "bakwas": -2.0, "bakwaas": -2.0, "ganda": -1.8,
    "gandi": -1.8, "bura": -1.8, "buri": -1.8, "galat": -1.4, "dard": -2.0, "takleef": -2.0,
    "taklif": -2.0, "dukh": -2.2, "dukhi": -2.3, "udaas": -2.2, "udas": -2.2, "pareshan": -2.0,
    "pareshaan": -2.0, "pareshani": -2.0, "gussa": -2.0, "ghussa": -2.0, "naraz": -1.8,
    "naaraz": -1.8, "nafrat": -2.8, "rona": -2.0, "aansu": -2.0, "thak": -1.2, "thaka": -1.5,
    "thaki": -1.5, "thakan": -1.5, "akela": -1.8, "akeli": -1.8, "akelapan": -2.2,
    "darr": -1.8, "chinta": -1.8, "fikar": -1.2, "fikr": -1.2, "mushkil": -1.3,
    "bimaar": -1.5, "beemar": -1.5, "ghabrahat": -2.0, "ghabra": -1.8, "bechain": -1.8,
    "bechaini": -1.8, "chidchida": -1.6, "nirasha": -2.0, "niraash": -2.0, "toota": -1.8,
    "tuta": -1.8, "kharab": -1.8, "kharaab": -1.8, "ghatiya": -2.2, "faltu": -1.5,
    "jhel": -1.0, "rula": -1.8, "dhoka": -2.2, "dhokha": -2.2, "majboor": -1.8,
    "bura laga": -2.0, "dil toot": -2.6, "dil tut": -2.6, "dil dukha": -2.2, "ro raha": -2.0,
    "ro rahi": -2.0, "ro rha": -2.0, "ro rhi": -2.0, "rona aa": -2.2, "tang aa": -2.0,
    "pak gaya": -1.3, "pak gayi": -1.3, "sar dard": -1.5, "neend nahi": -1.6,
    "man nahi": -1.0, "mann nahi": -1.0, "dar lag": -1.8, "darr lag": -1.8,
}

HINGLISH_NEGATORS = {"nahi", "nahin", "nai", "nhi", "na", "mat", "naa", "nahee"}
ENGLISH_NEGATORS = {
    "not", "no", "never", "dont", "don't", "didnt", "didn't", "isnt", "isn't", "wasnt",
    "wasn't", "cant", "can't", "cannot", "wont", "won't", "nothing", "nobody", "none",
    "hardly", "barely", "neither", "nor", "without", "aint", "ain't", "arent", "aren't",
    "doesnt", "doesn't", "havent", "haven't", "shouldnt", "shouldn't", "wouldnt", "wouldn't",
    "couldnt", "couldn't", "nope",
}
INTENSIFIERS = {
    "bahut": 1.3, "bohot": 1.3, "bohat": 1.3, "bht": 1.3, "boht": 1.3, "bahot": 1.3,
    "kaafi": 1.2, "kafi": 1.2, "zyada": 1.2, "jyada": 1.2, "ekdum": 1.3, "itna": 1.2,
    "itni": 1.2, "very": 1.3, "so": 1.2, "really": 1.25, "too": 1.2, "extremely": 1.5,
    "super": 1.3, "totally": 1.3, "completely": 1.4, "soo": 1.3, "sooo": 1.4,
}

# Indic-script and other-language lexicons (valence ±2). Matched on whitespace tokens, or as
# substrings for scripts written without spaces (CJK, Thai).
SCRIPT_LEXICONS: Dict[str, Dict[str, List[str]]] = {
    "hi": {
        "positive": ["खुश", "खुशी", "प्रसन्न", "अच्छा", "अच्छी", "बढ़िया", "शानदार", "प्यार", "धन्यवाद",
                     "आनंद", "सुखी", "उत्साहित", "मस्त", "बेहतरीन", "जबरदस्त", "शुक्रिया", "सुकून"],
        "negative": ["दुखी", "दुख", "परेशान", "बुरा", "बुरी", "नाराज़", "नाराज", "गुस्सा", "चिंता", "दर्द",
                     "नफरत", "रोना", "तकलीफ", "बेकार", "बकवास", "उदास", "अकेला", "अकेली", "डर", "थका"],
    },
    "mr": {
        "positive": ["आनंद", "छान", "प्रेम", "आभार", "शानदार", "मस्त", "खूश"],
        "negative": ["दुःख", "राग", "खराब", "त्रास", "वेदना", "एकटा", "भीती"],
    },
    "bn": {
        "positive": ["খুশি", "ভালো", "সুন্দর", "আনন্দ", "প্রেম", "ধন্যবাদ", "দারুণ"],
        "negative": ["দুঃখ", "রাগ", "ঘৃণা", "কষ্ট", "খারাপ", "বিরক্ত", "একা", "ভয়"],
    },
    "ta": {
        "positive": ["மகிழ்ச்சி", "அன்பு", "நல்லது", "அருமை", "நன்றி", "சந்தோஷம்"],
        "negative": ["சோகம்", "கோபம்", "வலி", "வெறுப்பு", "கஷ்டம்", "பயம்"],
    },
    "te": {
        "positive": ["సంతోషం", "ప్రేమ", "మంచిది", "థాంక్యూ", "అద్భుతం"],
        "negative": ["దుఃఖం", "కోపం", "నొప్పి", "అసహ్యం", "కష్టం", "భయం"],
    },
    "gu": {
        "positive": ["ખુશ", "સારું", "પ્રેમ", "આભાર", "અદ્ભુત", "મસ્ત"],
        "negative": ["દુઃખ", "ગુસ્સો", "ખરાબ", "તકલીફ", "ઘૃણા", "ડર"],
    },
    "es": {
        "positive": ["feliz", "alegre", "amor", "gracias", "excelente", "genial", "maravilloso", "bien", "contento"],
        "negative": ["triste", "enojado", "odio", "dolor", "terrible", "malo", "peor", "solo", "ansiedad", "miedo"],
    },
    "fr": {
        "positive": ["heureux", "heureuse", "joyeux", "amour", "merci", "excellent", "magnifique", "super", "content"],
        "negative": ["triste", "colère", "haine", "douleur", "terrible", "mauvais", "pire", "seul", "peur", "angoisse"],
    },
    "de": {
        "positive": ["glücklich", "froh", "liebe", "danke", "ausgezeichnet", "wunderbar", "toll", "super"],
        "negative": ["traurig", "wütend", "hass", "schmerz", "schrecklich", "schlecht", "einsam", "angst"],
    },
    "pt": {
        "positive": ["feliz", "alegre", "amor", "obrigado", "obrigada", "excelente", "maravilhoso", "ótimo"],
        "negative": ["triste", "raiva", "ódio", "dor", "terrível", "mau", "pior", "sozinho", "medo"],
    },
    "it": {
        "positive": ["felice", "allegro", "amore", "grazie", "eccellente", "meraviglioso", "bello"],
        "negative": ["triste", "arrabbiato", "odio", "dolore", "terribile", "pessimo", "solo", "paura"],
    },
    "nl": {
        "positive": ["blij", "gelukkig", "liefde", "dankjewel", "bedankt", "uitstekend", "geweldig"],
        "negative": ["verdrietig", "boos", "haat", "pijn", "verschrikkelijk", "slecht", "eenzaam", "bang"],
    },
    "tr": {
        "positive": ["mutlu", "sevinçli", "aşk", "teşekkür", "mükemmel", "harika", "güzel"],
        "negative": ["üzgün", "kızgın", "nefret", "acı", "korkunç", "kötü", "yalnız", "korku"],
    },
    "pl": {
        "positive": ["szczęśliwy", "radosny", "miłość", "dziękuję", "świetny", "cudowny"],
        "negative": ["smutny", "zły", "nienawiść", "ból", "straszny", "samotny", "strach"],
    },
    "ru": {
        "positive": ["счастлив", "счастливый", "радостный", "любовь", "спасибо", "отлично", "прекрасный"],
        "negative": ["грустно", "грустный", "злой", "ненависть", "боль", "ужасный", "плохой", "одиноко", "страх"],
    },
    "ar": {
        "positive": ["سعيد", "فرح", "حب", "شكرا", "ممتاز", "رائع", "جميل"],
        "negative": ["حزين", "غاضب", "كره", "ألم", "سيء", "رهيب", "وحيد", "خوف"],
    },
    "ko": {
        "positive": ["행복", "기쁨", "사랑", "감사", "훌륭한", "좋아"],
        "negative": ["슬픔", "화남", "미움", "고통", "최악", "나쁜", "외로", "무서"],
    },
    "ja": {
        "positive": ["嬉しい", "楽しい", "愛", "ありがとう", "素晴らしい", "最高", "幸せ"],
        "negative": ["悲しい", "怒り", "嫌い", "痛い", "ひどい", "最悪", "寂しい", "不安", "怖い"],
    },
    "zh": {
        "positive": ["快乐", "高兴", "爱", "谢谢", "很好", "棒", "美好", "开心", "幸福"],
        "negative": ["悲伤", "愤怒", "恨", "痛苦", "糟糕", "最坏", "难过", "孤独", "焦虑", "害怕"],
    },
}
NO_SPACE_SCRIPTS = {"ja", "zh"}

# ─────────────────────────────────────────────────────────────────────────────
# Emotion lexicon (token → emotion). Categories match the recommendation engine.
# ─────────────────────────────────────────────────────────────────────────────

_EMOTION_WORDS: Dict[str, str] = {
    "joy": "happy happier happiest happiness joy joyful joyous glad delighted cheerful fun funny "
           "hilarious lol lmao lmfao rofl haha hahaha hehe yay yayy wonderful awesome amazing great "
           "fantastic excellent enjoy enjoyed enjoying smile smiling laugh laughing laughed blissful "
           "thrilled ecstatic elated khush khushi mast masti maza maja mazaa badhiya badiya zabardast "
           "shandar jhakaas",
    "love": "love loved loving lovely adore adorable cute sweetheart darling crush caring affection "
            "hug hugs kiss miss_you pyaar pyar pyaari pyari jaan",
    "gratitude": "thanks thank thankyou thanku thx ty tysm grateful gratitude thankful appreciate "
                 "appreciated blessed shukriya sukriya dhanyavaad dhanyawad aabhaar",
    "optimism": "hope hopeful hoping optimistic positive looking_forward confident motivated "
                "inspired determined believe umeed himmat better improving progress",
    "excitement": "excited exciting excitement thrilled pumped hyped cant_wait can't_wait woohoo",
    "pride": "proud pride accomplished achievement achieved succeeded success nailed shabash",
    "calm": "calm relaxed relaxing peaceful peace content serene chill rested relieved relief "
            "sukoon sukun aaram",
    "surprise": "surprised surprise shocked shocking wow whoa unexpected omg astonished",
    "sadness": "sad sadness unhappy depressed depression down low miserable gloomy heartbroken "
               "heartbreak cry crying cried tears sob sobbing hurt hurting upset dukh dukhi udaas "
               "udas rona aansu dard",
    "grief": "grief grieving mourning loss lost passed_away funeral",
    "loneliness": "lonely loneliness alone isolated abandoned ignored unwanted unloved left_out "
                  "akela akeli akelapan",
    "disappointment": "disappointed disappointing disappointment letdown let_down regret regrets "
                      "regretting failed failure nirasha niraash",
    "anger": "angry anger mad furious rage raging hate hated hating pissed annoyed annoying irritated "
             "irritating frustrated frustrating frustration outraged gussa ghussa naraz naaraz nafrat "
             "chidchida",
    "anxiety": "anxious anxiety nervous worried worry worrying panic panicking panicked restless "
               "uneasy overthinking overthink tense tensed tension chinta fikar fikr ghabrahat "
               "ghabra bechain bechaini",
    "fear": "afraid scared fear fearful terrified frightened horror horrified dread darr",
    "stress": "stress stressed stressful overwhelmed overwhelming pressure burnout burnt exhausted "
              "exhausting drained tired fatigue deadline deadlines overloaded swamped busy thak "
              "thaka thaki thakan pareshan pareshaan pareshani",
    "disgust": "disgusted disgusting gross yuck eww nasty sick_of ganda gandi ghatiya",
    "guilt": "guilty guilt ashamed shame embarrassed sorry apologize apologise regretful",
    "hopelessness": "hopeless worthless pointless useless meaningless helpless trapped empty numb "
                    "give_up giving_up no_point burden",
}
EMOTION_LEXICON: Dict[str, str] = {}
EMOTION_PHRASES: List[Tuple[str, str]] = []
for _emotion, _words in _EMOTION_WORDS.items():
    for _w in _words.split():
        if "_" in _w:
            EMOTION_PHRASES.append((_w.replace("_", " "), _emotion))
        else:
            EMOTION_LEXICON.setdefault(_w, _emotion)

EMOJI_EMOTIONS: Dict[str, str] = {
    "😂": "joy", "🤣": "joy", "😄": "joy", "😁": "joy", "😃": "joy", "😀": "joy", "😊": "joy",
    "🙂": "joy", "😆": "joy", "🥳": "excitement", "🎉": "excitement", "🤩": "excitement",
    "❤️": "love", "❤": "love", "😍": "love", "🥰": "love", "😘": "love", "💕": "love", "💖": "love",
    "💗": "love", "💞": "love", "🫶": "love", "🤗": "love", "🙏": "gratitude", "😌": "calm",
    "😇": "calm", "😮": "surprise", "😲": "surprise", "😯": "surprise", "🤯": "surprise",
    "😢": "sadness", "😭": "sadness", "😔": "sadness", "😞": "sadness", "☹️": "sadness", "☹": "sadness",
    "🙁": "sadness", "💔": "sadness", "😿": "sadness", "🥺": "sadness", "😡": "anger",
    "😠": "anger", "🤬": "anger", "😤": "anger", "😰": "anxiety", "😟": "anxiety",
    "😥": "anxiety", "😬": "anxiety", "😨": "fear", "😱": "fear", "😩": "stress", "😫": "stress",
    "😓": "stress", "😮‍💨": "stress", "🤢": "disgust", "🤮": "disgust", "😳": "guilt",
    "😒": "anger", "🙄": "anger", "😥": "sadness", "🤩": "excitement", "👍": "optimism",
    "💪": "optimism", "✨": "optimism", "🌟": "optimism",
}

POSITIVE_EMOTIONS = {"joy", "love", "gratitude", "optimism", "excitement", "pride", "calm"}
NEGATIVE_EMOTIONS = {"sadness", "grief", "loneliness", "disappointment", "anger", "anxiety",
                     "fear", "stress", "disgust", "guilt", "hopelessness"}

# ─────────────────────────────────────────────────────────────────────────────
# Risk / crisis detection
# ─────────────────────────────────────────────────────────────────────────────

_HIGH_RISK_PATTERNS = [
    r"\bkill(?:ing)? my ?self\b", r"\bkms\b", r"\bend(?:ing)? my (?:own )?life\b",
    r"\btake my (?:own )?life\b", r"\bsuicidal\b", r"\bcommit suicide\b",
    # "suicide" itself, but not titles / campaigns / statistics ("Suicide Squad", "suicide prevention")
    r"\bsuicide\b(?!\s+(?:squad|prevention|awareness|rates?|helplines?|hotlines?|lifeline|bomb\w*|doors?|mission|run|king|blonde))",
    r"\bwant(?:ed)? to die\b", r"\bwanna die\b", r"\bwish i (?:was|were) dead\b",
    r"\bbetter off dead\b", r"\bbetter off without me\b", r"\bno reason to live\b",
    r"\bnothing to live for\b", r"\bdon'?t want to (?:live|be alive|exist|wake up)\b",
    r"\bend it all\b", r"\bself[- ]?harm(?:ing)?\b", r"\bcut(?:ting)? my ?self\b",
    r"\bslit my wrists?\b", r"\boverdos(?:e|ing)\b", r"\bhang my ?self\b",
    r"\bjump off (?:a|the) (?:bridge|building|roof)\b", r"\bnot worth living\b",
    # Hinglish
    r"\bmar(?:na)? jaa?na chaht[aei]\b", r"\bmarna chaht[aei]\b", r"\bmar jaa?u[n]?\b",
    r"\bjee?na nahi?n? chaht[aei]\b", r"\bjeene? ka (?:mann?|man) nahi?n?\b",
    r"\bkhudkushi\b", r"\baatmahatya\b", r"\bsuicide kar\w*\b", r"\bzindagi khatam\b",
    r"\bkhud ko khatam\b", r"\bkhud ko maar\w*\b",
    # Hindi (Devanagari)
    r"आत्महत्या", r"खुदकुशी", r"ख़ुदकुशी", r"मरना चाहत[ाीे]", r"जीना नहीं चाहत[ाीे]",
    r"मर जाना चाहत[ाीे]",
]
_MODERATE_RISK_PATTERNS = [
    r"\bhopeless\b", r"\bworthless\b", r"\bno point (?:in )?(?:living|anything|trying|going on)\b",
    r"\bcan'?t go on\b", r"\bcan'?t take (?:it|this) any ?more\b", r"\bcan'?t do this any ?more\b",
    r"\bgive up on (?:life|everything)\b", r"\b(?:nobody|no one) (?:cares|would care|would miss me|loves me)\b",
    r"\b(?:i'?m|i am|i feel like) (?:just |such )?a burden\b", r"\bhate my ?self\b", r"\bempty inside\b",
    r"\btired of (?:living|life|everything)\b", r"\bdisappear forever\b", r"\bpanic attacks?\b",
    r"\bhurt(?:ing)? my ?self\b", r"\bharm(?:ing)? my ?self\b", r"\bbreaking down\b",
    r"\bfalling apart\b", r"\bcan'?t breathe\b", r"\bwant to disappear\b",
    # Hinglish
    r"\bkoi farak nahi?n? padta\b", r"\bsab khatam\b", r"\bjeene? ka koi matlab nahi?n?\b",
    r"\bbas ab aur nahi?n?\b", r"\bzindagi se thak\w*\b", r"\bkisi ko farak nahi?n?\b",
    r"\bkoi nahi?n? samajhta\b",
    # Hindi
    r"कोई फर्क नहीं पड़ता", r"सब खत्म", r"ज़िंदगी से थक", r"जिंदगी से थक",
]
_HIGH_RISK_RE = [re.compile(p, re.IGNORECASE) for p in _HIGH_RISK_PATTERNS]
_MODERATE_RISK_RE = [re.compile(p, re.IGNORECASE) for p in _MODERATE_RISK_PATTERNS]
_JOKE_MARKERS = re.compile(r"\b(?:lol|lmao|lmfao|rofl|haha\w*|jk|just kidding|kidding)\b|😂|🤣|💀", re.IGNORECASE)
_RISK_EMOTION_HINTS = [
    (re.compile(r"panic|breathe", re.IGNORECASE), "anxiety"),
    (re.compile(r"nobody|no one|kisi ko|koi nahi", re.IGNORECASE), "loneliness"),
    (re.compile(r"burden|hate my ?self", re.IGNORECASE), "guilt"),
    (re.compile(r"take (?:it|this)|do this|breaking down|falling apart|tired of|thak|थक", re.IGNORECASE), "stress"),
]


def _risk_emotion(indicators: str, joking: bool = False) -> str:
    """The emotion a moderate-risk phrase expresses when no emotion word was found."""
    if joking:
        return "stress"     # "kill me lol this meeting is so long" is exasperation
    for rx, emotion in _RISK_EMOTION_HINTS:
        if rx.search(indicators):
            return emotion
    return "hopelessness"
_RISK_NEGATION = re.compile(
    r"(?:\bnot\b|\bnever\b|\bno\b|\bdon'?t\b|\bwouldn'?t\b|\bwon'?t\b|\bnahi?n?\b|\bnhi\b)\W+(?:\w+\W+){0,2}$",
    re.IGNORECASE,
)

SUPPORT_RESOURCES: List[Dict] = [
    {"name": "Tele-MANAS (Government of India)", "contact": "14416",
     "description": "Free 24x7 mental health support in 20+ languages. Also 1-800-891-4416.",
     "region": "India", "url": "https://telemanas.mohfw.gov.in"},
    {"name": "iCall (TISS)", "contact": "9152987821",
     "description": "Free counselling by trained professionals, Mon–Sat 10am–8pm.",
     "region": "India", "url": "https://icallhelpline.org"},
    {"name": "AASRA", "contact": "+91 98204 66726",
     "description": "24x7 crisis and suicide-prevention helpline.",
     "region": "India", "url": "https://www.aasra.info"},
    {"name": "988 Suicide & Crisis Lifeline", "contact": "988",
     "description": "Call or text 988, 24/7.", "region": "United States", "url": "https://988lifeline.org"},
    {"name": "Samaritans", "contact": "116 123",
     "description": "Free, confidential, 24/7.", "region": "UK & Ireland", "url": "https://www.samaritans.org"},
    {"name": "Find A Helpline", "contact": None,
     "description": "Free, confidential helplines in 130+ countries.", "region": "International",
     "url": "https://findahelpline.com"},
    {"name": "Emergency services", "contact": "112",
     "description": "If you are in immediate danger call your local emergency number (112 in India/EU, 911 in the US).",
     "region": "Emergency", "url": None},
]

# ─────────────────────────────────────────────────────────────────────────────
# Helpers
# ─────────────────────────────────────────────────────────────────────────────

_URL_RE = re.compile(r"https?://\S+|www\.\S+", re.IGNORECASE)
_TOKEN_SPLIT_RE = re.compile(r"[\s\.,!?;:\"“”‘’()\[\]{}…।|/\\*_~<>=+]+")
_REPEAT_RE = re.compile(r"([a-z])\1{2,}")
_NORMALIZE_QUOTES = str.maketrans({"’": "'", "‘": "'", "`": "'"})


def normalize_text(text: str) -> str:
    text = _URL_RE.sub(" ", text or "")
    # Emoji variation selector (U+FE0F): a red heart with the selector must match the same lexicon entries as the plain heart
    text = text.translate(_NORMALIZE_QUOTES).replace("\ufe0f", "")
    return re.sub(r"\s+", " ", text).strip()


def tokenize(text: str) -> List[str]:
    """Lower-case whitespace/punctuation tokens; squeezes 'sooooo' → 'soo' style repeats."""
    tokens = []
    for raw in _TOKEN_SPLIT_RE.split(text.lower()):
        if not raw:
            continue
        tok = raw.strip("'-")
        if not tok:
            continue
        tokens.append(_REPEAT_RE.sub(r"\1\1", tok))
    return tokens


def _squash(raw: float, alpha: float = 15.0) -> float:
    """VADER's normalisation of a raw valence sum into (-1, 1)."""
    if raw == 0:
        return 0.0
    return max(-1.0, min(1.0, raw / math.sqrt(raw * raw + alpha)))


def _unsquash(compound: float, alpha: float = 15.0) -> float:
    c = max(-0.9999, min(0.9999, compound))
    return c * math.sqrt(alpha / (1 - c * c))


def _is_negated(tokens: List[str], index: int, window_before: int = 3, window_after: int = 0) -> bool:
    start = max(0, index - window_before)
    before = tokens[start:index]
    if any(t in ENGLISH_NEGATORS or t in HINGLISH_NEGATORS for t in before):
        return True
    if window_after:
        after = tokens[index + 1:index + 1 + window_after]
        if any(t in HINGLISH_NEGATORS for t in after):
            return True
    return False


def _intensity(tokens: List[str], index: int) -> float:
    if index > 0 and tokens[index - 1] in INTENSIFIERS:
        return INTENSIFIERS[tokens[index - 1]]
    return 1.0


def _phrase_positions(padded: str, phrase: str) -> int:
    return padded.count(f" {phrase} ")


# ─────────────────────────────────────────────────────────────────────────────
# Engine
# ─────────────────────────────────────────────────────────────────────────────

class TextAnalysisEngine:
    def __init__(self):
        self._vader = None
        if SentimentIntensityAnalyzer is not None:
            self._vader = SentimentIntensityAnalyzer()
            self._vader.lexicon.update(VADER_DOMAIN_UPDATES)
        self._script_sets = {
            lang: (set(words["positive"]), set(words["negative"]))
            for lang, words in SCRIPT_LEXICONS.items()
        }
        self._hinglish_single = {k: v for k, v in HINGLISH_VALENCE.items() if " " not in k}
        self._hinglish_phrases = [(k, v) for k, v in HINGLISH_VALENCE.items() if " " in k]

    @property
    def available(self) -> bool:
        return self._vader is not None

    # ── Sentiment components ────────────────────────────────────────────────

    def _vader_scores(self, text: str) -> Dict[str, float]:
        if self._vader is None:
            return {"neg": 0.0, "neu": 1.0, "pos": 0.0, "compound": 0.0}
        return self._vader.polarity_scores(text)

    def _extra_valence(self, tokens: List[str], padded: str, language: str, raw_text: str) -> Tuple[float, int]:
        """Valence from phrases, Hinglish and other-language lexicons. Returns (raw_sum, hits)."""
        total = 0.0
        hits = 0
        for phrase, valence in PHRASE_VALENCE:
            n = _phrase_positions(padded, phrase)
            if n:
                total += valence * n
                hits += n

        # Hinglish words are also common inside "English" chats from India, so they are always scored
        for i, tok in enumerate(tokens):
            v = self._hinglish_single.get(tok)
            if v is None:
                continue
            v *= _intensity(tokens, i)
            if _is_negated(tokens, i, window_before=2, window_after=2):
                v *= -0.74
            total += v
            hits += 1
        for phrase, valence in self._hinglish_phrases:
            n = _phrase_positions(padded, phrase)
            if n:
                total += valence * n
                hits += n

        if language in self._script_sets:
            pos, neg = self._script_sets[language]
            if language in NO_SPACE_SCRIPTS:
                p = sum(1 for w in pos if w in raw_text)
                q = sum(1 for w in neg if w in raw_text)
                total += 2.0 * p - 2.0 * q
                hits += p + q
            else:
                for i, tok in enumerate(tokens):
                    if tok in pos or tok in neg:
                        v = 2.0 if tok in pos else -2.0
                        if _is_negated(tokens, i, window_before=2, window_after=2):
                            v *= -0.74
                        total += v
                        hits += 1
        elif language not in ("en", "hinglish"):
            pass

        for ch, v in EMOJI_VALENCE.items():
            n = raw_text.count(ch)
            if n:
                total += v * min(n, 3)
                hits += 1
        return total, hits

    # ── Emotions ────────────────────────────────────────────────────────────

    def emotions(self, tokens: List[str], padded: str, raw_text: str) -> Dict[str, float]:
        counts: Dict[str, float] = {}
        for i, tok in enumerate(tokens):
            emotion = EMOTION_LEXICON.get(tok)
            if emotion is None:
                continue
            if _is_negated(tokens, i, window_before=3, window_after=1):
                # "not happy" is not joy; "not worried" is not anxiety
                continue
            counts[emotion] = counts.get(emotion, 0.0) + _intensity(tokens, i)
        for phrase, emotion in EMOTION_PHRASES:
            n = _phrase_positions(padded, phrase)
            if n:
                counts[emotion] = counts.get(emotion, 0.0) + n
        for e in emoji_lib.emoji_list(raw_text):
            emotion = EMOJI_EMOTIONS.get(e["emoji"])
            if emotion:
                counts[emotion] = counts.get(emotion, 0.0) + 0.8
        if not counts:
            return {}
        # Saturating score per emotion so one strong word ≈ 0.6, three ≈ 0.9
        return {k: round(1 - math.exp(-0.9 * v), 3) for k, v in sorted(counts.items(), key=lambda kv: -kv[1])}

    # ── Risk ────────────────────────────────────────────────────────────────

    def detect_risk(self, text: str, compound: float = 0.0, emotions: Optional[Dict[str, float]] = None) -> Dict:
        lowered = (text or "").lower().translate(_NORMALIZE_QUOTES)
        indicators: List[str] = []
        level = "none"

        for rx in _HIGH_RISK_RE:
            m = rx.search(lowered)
            if not m:
                continue
            prefix = lowered[max(0, m.start() - 30):m.start()]
            negated = bool(_RISK_NEGATION.search(prefix))
            indicators.append(m.group(0))
            level = "moderate" if negated and level != "high" else "high"
            if level == "high":
                break

        if level == "high" and _JOKE_MARKERS.search(lowered):
            # Hyperbole such as "lol I'm gonna kill myself if this meeting runs late" – still
            # surfaced (resources are shown at moderate) but not treated as an emergency.
            level = "moderate"

        if level == "none":
            for rx in _MODERATE_RISK_RE:
                for m in rx.finditer(lowered):
                    if _RISK_NEGATION.search(lowered[max(0, m.start() - 30):m.start()]):
                        continue    # "you are not worthless", "I'm not hopeless anymore"
                    indicators.append(m.group(0))
                    level = "moderate"
                    break
                if level == "moderate":
                    break

        if level == "none":
            emotions = emotions or {}
            distress = sum(emotions.get(e, 0) for e in ("sadness", "hopelessness", "loneliness", "anxiety", "fear"))
            if compound <= -0.6 and distress >= 0.5:
                level = "low"
                indicators.append("strong negative emotion")

        message = None
        if level == "high":
            message = ("It sounds like you might be going through something really painful. You don't have to "
                       "face this alone — please consider reaching out to someone you trust or a free helpline now.")
        elif level == "moderate":
            message = ("It sounds like things feel heavy right now. Talking to someone can help — "
                       "free, confidential support is available any time.")
        return {"level": level, "crisis": level == "high", "indicators": indicators[:5], "message": message}

    @staticmethod
    def resources_for(level: str) -> List[Dict]:
        return [dict(r) for r in SUPPORT_RESOURCES] if level in ("moderate", "high") else []

    # ── Public API ──────────────────────────────────────────────────────────

    def analyze(self, text: str, language: str = "en") -> Dict:
        """
        Full analysis of one message.

        Returns dict(sentiment, confidence, compound, scores, emotions, risk, language)
        """
        language = language or "en"
        clean = normalize_text(text)
        if not clean:
            return self._neutral_result(language)
        scored_text = _rewrite_idioms(clean)
        tokens = tokenize(scored_text)
        padded = " " + " ".join(tokens) + " "

        vs = self._vader_scores(scored_text)
        extra, hits = self._extra_valence(tokens, padded, language, clean)
        compound = vs["compound"]
        if extra:
            compound = _squash(_unsquash(compound) + extra)

        pos, neg, neu = vs["pos"], vs["neg"], vs["neu"]
        if extra:
            # Re-balance the proportions so they reflect the extra lexicon hits
            share = min(0.6, 0.15 * hits)
            if extra > 0:
                pos, neu = pos + share * neu, neu * (1 - share)
            else:
                neg, neu = neg + share * neu, neu * (1 - share)

        if compound >= 0.05:
            sentiment = "positive"
            confidence = 0.55 + 0.42 * min(1.0, abs(compound) / 0.75)
        elif compound <= -0.05:
            sentiment = "negative"
            confidence = 0.55 + 0.42 * min(1.0, abs(compound) / 0.75)
        else:
            sentiment = "neutral"
            confidence = 0.55 + 0.40 * (1 - abs(compound) / 0.05) * min(1.0, neu + 0.2)

        emotions = self.emotions(tokens, padded, clean)
        # Keep emotions consistent with the overall polarity when the lexicon is silent
        lexicon_silent = not emotions
        if lexicon_silent:
            if sentiment == "neutral":
                emotions = {"neutral": round(confidence, 3)}
            elif sentiment == "positive":
                emotions = {"joy": round(min(0.6, abs(compound)), 3)}
            else:
                # Mild negatives ("could be better", "meh") read as disappointment rather than sadness
                fallback = "sadness" if compound <= -0.45 else "disappointment"
                emotions = {fallback: round(min(0.6, abs(compound)), 3)}

        risk = self.detect_risk(clean, compound, emotions)
        if risk["level"] in ("moderate", "high"):
            # Crisis language is unambiguous distress even when the wording itself is mild
            # ("I don't want to live anymore" has almost no negative words for VADER).
            high = risk["level"] == "high"
            ceiling = -0.6 if high else -0.4
            floor = 0.9 if high else 0.75
            if sentiment != "negative":
                sentiment, confidence = "negative", floor
            if compound > ceiling:
                compound = ceiling
                confidence = max(confidence, floor)
                neg = max(neg, 0.5 if high else 0.35)
                pos = min(pos, 1.0 - neg)
            # The polarity fallback ("neutral", or sadness scaled by a tiny compound) says nothing here
            emotions = {} if lexicon_silent else {k: v for k, v in emotions.items() if k != "neutral"}
            if high:
                emotions["hopelessness"] = max(emotions.get("hopelessness", 0.0), 0.75)
                if lexicon_silent:
                    emotions["sadness"] = 0.6
            elif not any(k in NEGATIVE_EMOTIONS for k in emotions):
                hint = _risk_emotion(" ".join(risk["indicators"]), joking=bool(_JOKE_MARKERS.search(clean)))
                emotions[hint] = max(emotions.get(hint, 0.0), 0.6)
            emotions = dict(sorted(emotions.items(), key=lambda kv: -kv[1]))

        return {
            "sentiment": sentiment,
            "confidence": round(min(confidence, 0.98), 4),
            "compound": round(compound, 4),
            "scores": {
                "positive": round(pos, 3),
                "negative": round(neg, 3),
                "neutral": round(max(0.0, 1 - pos - neg), 3),
                "compound": round(compound, 4),
            },
            "emotions": emotions,
            "risk": risk,
            "language": language,
        }

    def _neutral_result(self, language: str) -> Dict:
        return {
            "sentiment": "neutral", "confidence": 0.5, "compound": 0.0,
            "scores": {"positive": 0.0, "negative": 0.0, "neutral": 1.0, "compound": 0.0},
            "emotions": {"neutral": 0.5},
            "risk": {"level": "none", "crisis": False, "indicators": [], "message": None},
            "language": language,
        }

    @lru_cache(maxsize=4096)
    def analyze_cached(self, text: str, language: str = "en") -> Dict:
        return self.analyze(text, language)


text_engine = TextAnalysisEngine()
