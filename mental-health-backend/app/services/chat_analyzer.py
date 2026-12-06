"""
Chat Analysis Service
- Messaging patterns (frequency, most-active hours/days, message lengths)
- Response times and engagement (who initiates, back-and-forth exchanges)
- Per-participant sentiment (VADER + Hinglish/Indic lexicons), emotions and crisis language
- Relationship-health red flags, an overall health score and plain-language insights
- Multilingual: Hinglish, 6 Indian languages, 13 international languages
"""

from typing import List, Dict, Optional, Iterable
from datetime import datetime
from collections import Counter, defaultdict
from array import array
import re
import logging
import emoji

from .language_service import language_service
from .text_analysis import text_engine

logger = logging.getLogger(__name__)

DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
MAX_RESPONSE_MINUTES = 12 * 60      # longer gaps are a new conversation, not a "reply"
NEW_CONVERSATION_HOURS = 4


def normalize_name(name: Optional[str]) -> str:
    if not name:
        return ""
    name = re.sub(r"[‎‏‪-‮⁦-⁩﻿]", "", name)
    name = re.sub(r"^~\s*", "", name.strip())
    return re.sub(r"\s+", " ", name).casefold()


def match_participant(candidate: Optional[str], names: Iterable[str]) -> Optional[str]:
    """Find the chat participant matching what the user typed/selected (case/spacing-insensitive)."""
    target = normalize_name(candidate)
    if not target:
        return None
    names = list(names)
    for name in names:
        if normalize_name(name) == target:
            return name
    # "Rahul" typed while the export says "Rahul Sharma" (only when unambiguous)
    partial = [n for n in names if normalize_name(n).split(" ")[0] == target.split(" ")[0]]
    return partial[0] if len(partial) == 1 else None


def _language_info(lang_code: str) -> Dict:
    info = language_service.get_language_info(lang_code)
    return {
        "detected_language": lang_code,
        "language_name":     info.get("name", "English"),
        "native_name":       info.get("native", "English"),
        "region":            info.get("region", "international"),
        "script":            info.get("script", "latin"),
    }


def _empty_analysis() -> Dict:
    """Return empty analysis structure"""
    return {
        'participants': {},
        'basic_stats': {},
        'messaging_patterns': {},
        'engagement_metrics': {},
        'sentiment_analysis': {},
        'red_flags': {'red_flags': [], 'warnings': [], 'total_red_flags': 0, 'total_warnings': 0,
                      'overall_health': 'healthy'},
        'emoji_stats': {},
        'time_analysis': {},
        'language_info': _language_info('en'),
        'conversation_period': {},
        'summary': {'health_score': 100, 'overall_health': 'healthy', 'your_name': None,
                    'saved_to_dashboard': 0, 'crisis_messages': 0, 'insights': [], 'has_timestamps': True},
    }


def _median(values) -> float:
    ordered = sorted(values)
    n = len(ordered)
    if n == 0:
        return 0.0
    mid = n // 2
    return ordered[mid] if n % 2 else (ordered[mid - 1] + ordered[mid]) / 2


def _fmt_minutes(minutes: float) -> str:
    if minutes < 1:
        return "under a minute"
    if minutes < 60:
        return f"{minutes:.0f} min"
    return f"{minutes / 60:.1f} h"


class ConversationAccumulator:
    """
    Builds the full conversation analysis one message at a time, so a chat of any
    size can be analyzed without holding all of its messages in memory.

    Messages must be added in timestamp order (ties in their original order), and the
    total message count must be known up front (the frequency-drop red flag needs it).
    Each added message dict gets an `_analysis` key (sentiment result) that callers may reuse.
    """

    def __init__(self, total_messages: int, current_user_name: Optional[str] = None,
                 language: str = "en", has_timestamps: bool = True):
        self.total_messages = total_messages
        self.current_user_name = current_user_name
        self.language = language or "en"
        self.has_timestamps = has_timestamps
        self.split_point = int(total_messages * 0.75)

        self.count = 0
        self.first_ts = self.last_ts = None
        self.prev_sender = self.prev_ts = None

        # Basic stats
        self.sender_counts = Counter()
        self.length_sum = 0
        self.text_count = 0
        self.media_count = 0
        self.longest = self.shortest = None  # (sender, length)

        # Messaging patterns
        self.by_date = defaultdict(int)
        self.by_hour = defaultdict(int)
        self.by_weekday = defaultdict(int)
        self.sender_last_ts = {}
        self.sender_gaps = defaultdict(lambda: array('d'))  # hours between a sender's consecutive messages

        # Engagement
        self.responses = defaultdict(lambda: array('d'))  # responder -> minutes
        self.initiations = defaultdict(int)
        self.exchange_len = 0
        self.exchanges_total = self.exchanges_sum = self.exchanges_max = 0

        # Sentiment, emotions, risk, red flags, emojis, time patterns
        self.sentiment_counts = defaultdict(lambda: [0, 0, 0])  # positive, negative, neutral
        self.compound_sum = defaultdict(float)
        self.scored_counts = defaultdict(int)
        self.emotion_totals = defaultdict(Counter)
        self.crisis_counts = defaultdict(int)
        self.distress_counts = defaultdict(int)
        self.sender_length_sum = defaultdict(int)
        self.sender_text_count = defaultdict(int)
        self.sender_questions = defaultdict(int)
        self.sender_emojis = defaultdict(Counter)
        self.weekly_responses = defaultdict(lambda: array('d'))
        self.historical_first = self.historical_last = self.recent_first = None

    def add_many(self, messages: Iterable[Dict]) -> None:
        for msg in messages:
            self.add(msg)

    def add(self, msg: Dict) -> None:
        sender, ts, text = msg['sender'], msg['timestamp'], msg.get('message') or ''
        kind = msg.get('kind') or 'text'
        i = self.count
        self.count += 1

        if i == 0:
            self.first_ts = ts
            self.historical_first = ts
        if i == self.split_point - 1:
            self.historical_last = ts
        if i == self.split_point:
            self.recent_first = ts
        self.last_ts = ts

        self.sender_counts[sender] += 1
        if kind == 'text':
            length = len(text)
            self.text_count += 1
            self.length_sum += length
            self.sender_length_sum[sender] += length
            self.sender_text_count[sender] += 1
            if self.longest is None or length > self.longest[1]:
                self.longest = (sender, length)
            if self.shortest is None or length < self.shortest[1]:
                self.shortest = (sender, length)
        else:
            self.media_count += 1

        self.by_date[ts.date()] += 1
        self.by_hour[ts.hour] += 1
        self.by_weekday[DAY_NAMES[ts.weekday()]] += 1
        last = self.sender_last_ts.get(sender)
        if last is not None:
            self.sender_gaps[sender].append((ts - last).total_seconds() / 3600)
        self.sender_last_ts[sender] = ts

        if i == 0:
            self.initiations[sender] += 1
            self.exchange_len = 1
        else:
            gap_minutes = (ts - self.prev_ts).total_seconds() / 60
            if self.prev_sender != sender:
                if 0 <= gap_minutes <= MAX_RESPONSE_MINUTES:
                    self.responses[sender].append(gap_minutes)
                    self.weekly_responses[ts.strftime('%Y-W%W')].append(gap_minutes)
                self.exchange_len += 1
            else:
                # Same sender, end exchange if it has >= 2 messages
                if self.exchange_len >= 2:
                    self._record_exchange(self.exchange_len)
                self.exchange_len = 1
            # New conversation after a long silence
            if gap_minutes / 60 > NEW_CONVERSATION_HOURS:
                self.initiations[sender] += 1

        if kind == 'text' and text.strip():
            result = text_engine.analyze(text, self.language)
            msg['_analysis'] = result
            idx = {'positive': 0, 'negative': 1}.get(result['sentiment'], 2)
            self.sentiment_counts[sender][idx] += 1
            self.compound_sum[sender] += result['compound']
            self.scored_counts[sender] += 1
            for emotion, score in result['emotions'].items():
                if emotion != 'neutral':
                    self.emotion_totals[sender][emotion] += score
            level = result['risk']['level']
            if level == 'high':
                self.crisis_counts[sender] += 1
            elif level == 'moderate':
                self.distress_counts[sender] += 1
            if '?' in text:
                self.sender_questions[sender] += 1
            self.sender_emojis[sender].update(e['emoji'] for e in emoji.emoji_list(text))

        self.prev_sender, self.prev_ts = sender, ts

    def _record_exchange(self, length: int) -> None:
        self.exchanges_total += 1
        self.exchanges_sum += length
        self.exchanges_max = max(self.exchanges_max, length)

    # ── Result ───────────────────────────────────────────────────────────────

    def _span_days(self) -> int:
        """Calendar days the chat covers: messages on Dec 3 and Dec 4 span 2 days, a single day is 1."""
        return (self.last_ts.date() - self.first_ts.date()).days + 1

    def result(self) -> Dict:
        if self.count == 0:
            return _empty_analysis()
        if self.count != self.total_messages:
            raise ValueError(f"Expected {self.total_messages} messages, got {self.count}")

        you = match_participant(self.current_user_name, self.sender_counts.keys())
        participants = {}
        for sender, count in self.sender_counts.most_common():
            participants[sender] = {
                'name': sender,
                'role': 'you' if sender == you else 'other',
                'message_count': count,
            }

        engagement = self._engagement_metrics(participants)
        sentiment = self._sentiment_distribution(participants)
        red_flags = self._red_flags(participants, engagement, sentiment)
        messaging = self._messaging_patterns(participants)
        analysis = {
            "participants":       participants,
            "basic_stats":        self._basic_stats(participants),
            "messaging_patterns": messaging,
            "engagement_metrics": engagement,
            "sentiment_analysis": sentiment,
            "red_flags":          red_flags,
            "emoji_stats":        self._emoji_stats(participants),
            "time_analysis":      self._time_patterns(),
            "language_info":      _language_info(self.language),
            "conversation_period": {
                "start":         self.first_ts.isoformat(),
                "end":           self.last_ts.isoformat(),
                "duration_days": self._span_days(),
            },
        }
        analysis["summary"] = self._summary(analysis, you)
        return analysis

    def _basic_stats(self, participants: Dict) -> Dict:
        return {
            'total_messages': self.count,
            'messages_per_participant': {name: info['message_count'] for name, info in participants.items()},
            'average_message_length': round(self.length_sum / self.text_count, 1) if self.text_count else 0,
            'longest_message': {'sender': self.longest[0], 'length': self.longest[1]} if self.longest else {'sender': None, 'length': 0},
            'shortest_message': {'sender': self.shortest[0], 'length': self.shortest[1]} if self.shortest else {'sender': None, 'length': 0},
            'media_messages': self.media_count,
        }

    def _messaging_patterns(self, participants: Dict) -> Dict:
        if not self.has_timestamps:
            return {'most_active_days': [], 'most_active_hours': [], 'frequency_per_participant': {},
                    'day_of_week_distribution': {}}
        most_active_days = sorted(self.by_date.items(), key=lambda x: x[1], reverse=True)[:5]
        most_active_hours = sorted(self.by_hour.items(), key=lambda x: x[1], reverse=True)[:5]

        span_days = self._span_days()
        freq_by_participant = {}
        for name in participants:
            gaps = self.sender_gaps.get(name)
            if gaps:
                freq_by_participant[name] = {
                    'average_hours_between_messages': round(sum(gaps) / len(gaps), 2),
                    'messages_per_day': round(participants[name]['message_count'] / span_days, 2)
                }

        return {
            'most_active_days': [{'date': str(date), 'count': count} for date, count in most_active_days],
            'most_active_hours': [{'hour': f"{hour:02d}:00", 'count': count} for hour, count in most_active_hours],
            'frequency_per_participant': freq_by_participant,
            'day_of_week_distribution': {day: self.by_weekday[day] for day in DAY_NAMES if self.by_weekday.get(day)},
        }

    def _engagement_metrics(self, participants: Dict) -> Dict:
        avg_response_by_participant = {}
        if self.has_timestamps:
            for name in participants:
                times = self.responses.get(name)
                if times:
                    avg_response_by_participant[name] = {
                        'average_minutes': round(sum(times) / len(times), 2),
                        'median_minutes': round(_median(times), 2),
                        'fastest_minutes': round(min(times), 2),
                        'slowest_minutes': round(max(times), 2),
                        'replies_counted': len(times),
                    }

        total, length_sum, longest = self.exchanges_total, self.exchanges_sum, self.exchanges_max
        if self.exchange_len >= 2:  # the conversation ends mid-exchange
            total, length_sum, longest = total + 1, length_sum + self.exchange_len, max(longest, self.exchange_len)

        return {
            'response_time_analysis': avg_response_by_participant,
            'conversation_initiations': dict(self.initiations) if self.has_timestamps else {},
            'back_and_forth_metrics': {
                'total_exchanges': total,
                'average_exchange_length': round(length_sum / total if total else 0, 2),
                'longest_exchange': longest if total else 0
            }
        }

    def _sentiment_distribution(self, participants: Dict) -> Dict:
        sentiment_by_participant = {}
        for name in participants:
            positive_count, negative_count, neutral_count = self.sentiment_counts[name]
            scored = self.scored_counts[name]
            avg = self.compound_sum[name] / scored if scored else 0.0
            pos_ratio = positive_count / scored if scored else 0
            neg_ratio = negative_count / scored if scored else 0
            if scored == 0:
                overall = 'neutral'
            elif pos_ratio >= 0.25 and neg_ratio >= 0.25 and abs(pos_ratio - neg_ratio) < 0.1:
                overall = 'mixed'
            elif avg >= 0.05 and pos_ratio > neg_ratio:
                overall = 'positive'
            elif avg <= -0.05 and neg_ratio > pos_ratio:
                overall = 'negative'
            else:
                overall = 'neutral'
            emotions = self.emotion_totals[name]
            emotion_total = sum(emotions.values()) or 1
            sentiment_by_participant[name] = {
                'positive_messages': positive_count,
                'negative_messages': negative_count,
                'neutral_messages':  neutral_count,
                'positive_ratio':    round(pos_ratio, 3),
                'negative_ratio':    round(neg_ratio, 3),
                'neutral_ratio':     round(neutral_count / scored, 3) if scored else 0,
                'overall':           overall,
                'average_score':     round(avg, 3),
                'top_emotions':      [{'emotion': e, 'share': round(v / emotion_total, 3)}
                                      for e, v in emotions.most_common(5)],
                'crisis_messages':   self.crisis_counts[name],
            }
        return sentiment_by_participant

    def _red_flags(self, participants: Dict, engagement: Dict, sentiment: Dict) -> Dict:
        """Detect potential red flags in communication patterns"""
        red_flags = []
        warnings = []

        crisis_total = sum(self.crisis_counts.values())
        if crisis_total:
            red_flags.append({
                'type': 'crisis_language',
                'severity': 'high',
                'description': f"{crisis_total} message{'s' if crisis_total != 1 else ''} contain{'s' if crisis_total == 1 else ''} "
                               f"language about self-harm or not wanting to live",
                'suggestion': "If this is you or someone you care about, please reach out — free, confidential help "
                              "is available 24x7 (India: Tele-MANAS 14416, US: 988, UK: 116 123).",
            })
        distress_total = sum(self.distress_counts.values())
        if distress_total:
            # Even one "I feel worthless" is worth surfacing, though it is not a crisis on its own
            many = distress_total != 1
            warnings.append({
                'type': 'emotional_distress',
                'severity': 'medium',
                'description': f"{distress_total} message{'s' if many else ''} express{'' if many else 'es'} "
                               f"hopelessness or intense distress",
                'suggestion': "Checking in and offering support (or seeking it) can make a real difference",
            })

        # Significant imbalance in message counts
        if len(participants) == 2:
            counts = list(participants.values())
            ratio = max(counts[0]['message_count'], counts[1]['message_count']) / max(1, min(counts[0]['message_count'], counts[1]['message_count']))
            if ratio > 3:
                red_flags.append({
                    'type': 'message_imbalance',
                    'severity': 'high',
                    'description': f"Significant message imbalance: one person sends {ratio:.1f}x more messages",
                    'suggestion': "This may indicate unequal investment in the conversation"
                })
            elif ratio > 2:
                warnings.append({
                    'type': 'message_imbalance',
                    'severity': 'medium',
                    'description': f"Message imbalance detected: one person sends {ratio:.1f}x more messages",
                    'suggestion': "Consider if both people are equally engaged"
                })

        # Persistently negative tone
        for name, s in sentiment.items():
            scored = s['positive_messages'] + s['negative_messages'] + s['neutral_messages']
            if scored >= 20 and s['negative_ratio'] >= 0.4:
                warnings.append({
                    'type': 'negative_tone',
                    'severity': 'medium',
                    'description': f"{s['negative_ratio'] * 100:.0f}% of {name}'s messages have a negative tone",
                    'suggestion': "Frequent negativity can signal stress, conflict or low mood worth talking about"
                })

        if self.has_timestamps:
            # Slow responses
            for name, times in engagement.get('response_time_analysis', {}).items():
                median_minutes = times.get('median_minutes', 0)
                if median_minutes > 180 and times.get('replies_counted', 0) >= 5:
                    warnings.append({
                        'type': 'slow_responses',
                        'severity': 'medium',
                        'description': f"{name} usually takes about {median_minutes / 60:.1f} hours to reply",
                        'suggestion': "Delayed responses might indicate low prioritization (or just a busy schedule)"
                    })

            # Drop in message frequency (recent 25% vs historical 75%)
            if self.count > 40 and self.historical_last and self.recent_first:
                historical_period = max((self.historical_last - self.historical_first).days, 1)
                recent_period = max((self.last_ts - self.recent_first).days, 1)
                historical_rate = self.split_point / historical_period
                recent_rate = (self.count - self.split_point) / recent_period
                if historical_rate > 0 and recent_rate < historical_rate * 0.5:
                    red_flags.append({
                        'type': 'frequency_drop',
                        'severity': 'high',
                        'description': f"Messaging frequency dropped by {((historical_rate - recent_rate) / historical_rate * 100):.0f}% recently",
                        'suggestion': "Significant decrease in communication may indicate fading interest or distance"
                    })

            # One-sided conversation initiation
            initiations = engagement.get('conversation_initiations', {})
            if len(initiations) == 2 and sum(initiations.values()) >= 10:
                counts = list(initiations.values())
                if max(counts) / max(1, min(counts)) > 4:
                    red_flags.append({
                        'type': 'one_sided_initiation',
                        'severity': 'high',
                        'description': "One person starts conversations more than 4x as often",
                        'suggestion': "Consider if the other person is reciprocating interest"
                    })

        # Low engagement (short responses, no questions)
        for name in participants:
            text_count = self.sender_text_count.get(name, 0)
            if text_count > 10:
                avg_length = self.sender_length_sum[name] / text_count
                question_ratio = self.sender_questions.get(name, 0) / text_count
                if avg_length < 15 and question_ratio < 0.05:
                    warnings.append({
                        'type': 'low_engagement',
                        'severity': 'medium',
                        'description': f"{name} sends short messages (avg {avg_length:.0f} chars) and rarely asks questions",
                        'suggestion': "Short, non-inquisitive responses may indicate low engagement"
                    })

        return {
            'red_flags': red_flags,
            'warnings': warnings,
            'total_red_flags': len(red_flags),
            'total_warnings': len(warnings),
            'overall_health': self._health_label(self._health_score(red_flags, warnings, sentiment), crisis_total),
        }

    def _health_score(self, red_flags: List, warnings: List, sentiment: Dict) -> int:
        score = 100.0
        score -= 18 * sum(1 for f in red_flags if f['type'] != 'crisis_language')
        score -= 7 * len(warnings)
        if any(f['type'] == 'crisis_language' for f in red_flags):
            score -= 30
        scored = sum(s['positive_messages'] + s['negative_messages'] + s['neutral_messages'] for s in sentiment.values())
        if scored:
            neg = sum(s['negative_messages'] for s in sentiment.values()) / scored
            pos = sum(s['positive_messages'] for s in sentiment.values()) / scored
            score -= min(25, max(0.0, neg - 0.15) * 60)
            score += min(8, max(0.0, pos - 0.35) * 25)
        # A warm tone must not hide a problem: a perfect score means nothing was flagged
        if red_flags:
            score = min(score, 85)
        elif warnings:
            score = min(score, 95)
        return int(max(0, min(100, round(score))))

    @staticmethod
    def _health_label(score: int, crisis_total: int) -> str:
        if score >= 75:
            label = 'healthy'
        elif score >= 55:
            label = 'moderate'
        elif score >= 35:
            label = 'concerning'
        else:
            label = 'unhealthy'
        if crisis_total and label in ('healthy', 'moderate'):
            label = 'concerning'
        return label

    def _emoji_stats(self, participants: Dict) -> Dict:
        emoji_by_participant = {}
        for name in participants:
            emoji_counter = self.sender_emojis[name]
            total_emojis = sum(emoji_counter.values())
            message_count = participants[name]['message_count']
            emoji_by_participant[name] = {
                'total_emojis': total_emojis,
                'unique_emojis': len(emoji_counter),
                'emojis_per_message': round(total_emojis / message_count, 2) if message_count else 0,
                'most_used_emojis': [
                    {'emoji': em, 'count': count}
                    for em, count in emoji_counter.most_common(10)
                ]
            }
        return emoji_by_participant

    def _time_patterns(self) -> Dict:
        """Response time trends by week (only real replies, see MAX_RESPONSE_MINUTES)"""
        if not self.has_timestamps:
            return {'weekly_response_trends': {}}
        return {
            'weekly_response_trends': {
                week: {
                    'average_response_minutes': round(sum(times) / len(times), 2) if times else 0,
                    'messages': len(times)
                }
                for week, times in sorted(self.weekly_responses.items())
            }
        }

    def _summary(self, analysis: Dict, you: Optional[str]) -> Dict:
        red = analysis['red_flags']
        sentiment = analysis['sentiment_analysis']
        score = self._health_score(red['red_flags'], red['warnings'], sentiment)
        crisis_total = sum(self.crisis_counts.values())
        insights: List[str] = []

        participants = analysis['participants']
        if participants and self.count:
            top_name, top = next(iter(participants.items()))
            if len(participants) > 1:
                insights.append(f"{top_name} sent {top['message_count'] / self.count * 100:.0f}% of all messages.")
        focus = [you] if you else list(participants.keys())[:2]
        for name in focus:
            s = sentiment.get(name)
            if not s:
                continue
            who = "Your" if name == you else f"{name}'s"
            insights.append(f"{who} tone is mostly {s['overall']} "
                            f"({s['positive_ratio'] * 100:.0f}% positive, {s['negative_ratio'] * 100:.0f}% negative).")
            if s['top_emotions']:
                emotions = ", ".join(e['emotion'] for e in s['top_emotions'][:3])
                insights.append(f"Strongest emotions in {who.lower() if name == you else who} messages: {emotions}.")
        if self.has_timestamps:
            hours = analysis['messaging_patterns'].get('most_active_hours') or []
            if hours:
                insights.append(f"Most active around {hours[0]['hour']}.")
            for name, times in list(analysis['engagement_metrics'].get('response_time_analysis', {}).items())[:2]:
                insights.append(f"{name} typically replies in {_fmt_minutes(times['median_minutes'])}.")
            days = self._span_days()
            insights.append(f"{self.count / days:.1f} messages per day on average over {days} day{'s' if days != 1 else ''}.")
        else:
            insights.append("This export has no timestamps, so time-based insights are not available.")
        if crisis_total:
            insights.insert(0, "Some messages mention self-harm or not wanting to live. Support is available 24x7 — "
                               "you don't have to handle this alone.")

        return {
            'health_score': score,
            'overall_health': red['overall_health'],
            'your_name': you,
            'saved_to_dashboard': 0,
            'crisis_messages': crisis_total,
            'insights': insights[:8],
            'has_timestamps': self.has_timestamps,
        }


class ChatAnalyzer:
    """Comprehensive chat analysis engine"""

    def analyze_conversation(
        self,
        messages: List[Dict],
        current_user_name: str = None,
        language: Optional[str] = None,
        has_timestamps: bool = True,
    ) -> Dict:
        """Analyse a conversation held in memory (large imports stream through ConversationAccumulator)."""
        if not messages:
            return _empty_analysis()

        messages = sorted(messages, key=lambda x: x["timestamp"])
        detected_language = self._detect_conversation_language(messages, language)

        accumulator = ConversationAccumulator(len(messages), current_user_name, detected_language, has_timestamps)
        accumulator.add_many(messages)
        return accumulator.result()

    # ── Language helpers ──────────────────────────────────────────────────────

    def _detect_conversation_language(
        self, messages: List[Dict], override: Optional[str] = None
    ) -> str:
        """Dominant language from up to 40 non-trivial messages spread over the chat."""
        if override and language_service.is_supported(override):
            return override

        candidates = [m.get("message", "").strip() for m in messages
                      if (m.get("kind") or "text") == "text" and len(m.get("message", "").strip()) > 10]
        if not candidates:
            return "en"
        step = max(1, len(candidates) // 40)
        sample_texts = candidates[::step][:40]

        lang_votes: Dict[str, float] = {}
        for text in sample_texts:
            lang, conf = language_service.detect_language(text)
            if conf > 0.4:
                lang_votes[lang] = lang_votes.get(lang, 0) + conf

        if not lang_votes:
            return "en"
        dominant = max(lang_votes, key=lang_votes.__getitem__)
        # Hinglish chats contain plenty of plain-English lines; a solid Hinglish share wins
        if dominant == "en" and lang_votes.get("hinglish", 0) >= 0.3 * sum(lang_votes.values()):
            dominant = "hinglish"
        logger.info(f"Dominant conversation language: {dominant} (votes: {lang_votes})")
        return dominant

    def _empty_analysis(self) -> Dict:
        return _empty_analysis()


# Singleton instance
chat_analyzer = ChatAnalyzer()
