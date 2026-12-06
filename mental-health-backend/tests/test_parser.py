"""Chat export parsing (WhatsApp Android/iOS in any locale, Telegram, Discord, generic) and analysis."""
import json

from app.services.chat_analyzer import ChatAnalyzer, match_participant
from app.services.chat_parser import chat_parser

WA_ANDROID_12H = """12/05/2025, 9:15 am - Messages and calls are end-to-end encrypted. No one outside of this chat can read them.
12/05/2025, 9:16 am - Rahul: Good morning! How are you?
12/05/2025, 9:17 am - Asha Rao: I'm feeling a bit low today
12/05/2025, 9:18 am - Rahul: Oh no, what happened?
continued on a new line
13/05/2025, 10:02 pm - Asha Rao: <Media omitted>
13/05/2025, 10:03 pm - Asha Rao: thanks for listening yesterday, means a lot ❤️
"""

WA_IOS = """[05/12/25, 9:16:01 PM] Rahul: Hey!
[05/12/25, 9:17:12 PM] Asha: I'm so happy today
[05/13/25, 8:00:00 AM] Rahul: image omitted
[05/13/25, 8:01:00 AM] Asha: This message was deleted
"""

WA_24H_US = """3/14/24, 18:05 - Sam: are we still on for tonight?
3/14/24, 18:06 - Priya: yes! can't wait
3/15/24, 09:30 - Sam: that was fun
"""

TELEGRAM = json.dumps({
    "name": "Rahul",
    "type": "personal_chat",
    "messages": [
        {"id": 1, "type": "message", "date": "2025-05-12T09:16:00", "from": "Rahul", "text": "Hello!"},
        {"id": 2, "type": "message", "date": "2025-05-12T09:17:00", "from": "Asha",
         "text": ["I am ", {"type": "bold", "text": "very"}, " stressed"]},
        {"id": 3, "type": "service", "date": "2025-05-12T09:18:00", "actor": "Asha", "action": "pin_message"},
    ],
})

DISCORD = """==============================================================
Guild: Direct Messages / rahul
Channel: rahul
==============================================================

[5/12/2025 9:16 AM] rahul
hello there

[5/12/2025 9:17 AM] asha
feeling great today
"""


def test_whatsapp_android_dd_mm_12h_lowercase():
    parsed = chat_parser.parse_with_meta(WA_ANDROID_12H)
    msgs = parsed["messages"]
    assert parsed["format"] == "whatsapp"
    assert parsed["date_order"] == "DMY"
    assert [m["sender"] for m in msgs] == ["Rahul", "Asha Rao", "Rahul", "Asha Rao", "Asha Rao"]
    assert msgs[2]["message"] == "Oh no, what happened?\ncontinued on a new line"
    assert msgs[3]["kind"] == "media"
    assert msgs[4]["timestamp"].day == 13 and msgs[4]["timestamp"].hour == 22


def test_whatsapp_ios_brackets_and_media():
    msgs = chat_parser.parse_with_meta(WA_IOS)["messages"]
    assert len(msgs) == 4
    assert msgs[2]["kind"] == "media"
    assert msgs[3]["kind"] in ("deleted", "media")
    assert msgs[1]["timestamp"].hour == 21


def test_whatsapp_us_month_first_24h():
    parsed = chat_parser.parse_with_meta(WA_24H_US)
    assert parsed["date_order"] == "MDY"
    assert parsed["messages"][0]["timestamp"].month == 3 and parsed["messages"][0]["timestamp"].day == 14


def test_telegram_json_with_formatted_text():
    parsed = chat_parser.parse_with_meta(TELEGRAM)
    msgs = parsed["messages"]
    assert parsed["format"] == "telegram"
    assert len(msgs) == 2
    assert msgs[1]["message"] == "I am very stressed"


def test_discord_export():
    parsed = chat_parser.parse_with_meta(DISCORD)
    assert parsed["format"] == "discord"
    assert [m["message"] for m in parsed["messages"]] == ["hello there", "feeling great today"]


def test_generic_without_timestamps():
    parsed = chat_parser.parse_with_meta("Rahul: hi\nAsha: hello, how are you?\nRahul: good, you?")
    assert len(parsed["messages"]) == 3
    assert parsed["has_timestamps"] is False


def test_wrong_format_hint_falls_back_to_detection():
    parsed = chat_parser.parse_with_meta(WA_ANDROID_12H, format_type="generic")
    assert parsed["messages"][0]["sender"] == "Rahul"


def test_participant_matching_is_case_and_space_insensitive():
    assert match_participant("  asha rao ", ["Rahul", "Asha Rao"]) == "Asha Rao"
    assert match_participant("nobody", ["Rahul", "Asha Rao"]) is None


def test_conversation_analysis_summary():
    msgs = chat_parser.parse_with_meta(WA_ANDROID_12H)["messages"]
    result = ChatAnalyzer().analyze_conversation(msgs, current_user_name="asha rao")
    assert result["summary"]["your_name"] == "Asha Rao"
    assert result["summary"]["overall_health"] in ("healthy", "moderate", "concerning", "unhealthy")
    assert 0 <= result["summary"]["health_score"] <= 100
    assert result["basic_stats"]["media_messages"] == 1
    assert set(result["sentiment_analysis"]) == {"Rahul", "Asha Rao"}


def test_duration_counts_calendar_days():
    # 9:15 pm on the 12th to 8:01 am on the 13th is under 24 hours but spans two days
    msgs = chat_parser.parse_with_meta(WA_IOS)["messages"]
    result = ChatAnalyzer().analyze_conversation(msgs, current_user_name="Asha")
    assert result["conversation_period"]["duration_days"] == 2
    assert any(i.endswith("over 2 days.") for i in result["summary"]["insights"])
    same_day = [m for m in msgs if m["timestamp"].date() == msgs[0]["timestamp"].date()]
    one = ChatAnalyzer().analyze_conversation(same_day, current_user_name="Asha")
    assert one["conversation_period"]["duration_days"] == 1


DISTRESS_CHAT = """10/05/2025, 9:16 am - Rahul: Good morning! How are you?
10/05/2025, 9:17 am - Asha: I'm feeling a bit low, my manager yelled at me, I feel worthless
10/05/2025, 9:18 am - Rahul: You are not worthless. I'm here for you, call me anytime
10/05/2025, 9:19 am - Asha: thank you so much, that means a lot ❤️
10/05/2025, 9:20 am - Rahul: always! dinner this weekend?
10/05/2025, 9:21 am - Asha: yes! that would be lovely
"""


def test_single_distress_message_is_surfaced_and_caps_the_score():
    msgs = chat_parser.parse_with_meta(DISTRESS_CHAT)["messages"]
    result = ChatAnalyzer().analyze_conversation(msgs, current_user_name="Asha")
    warnings = result["red_flags"]["warnings"]
    assert [w["type"] for w in warnings] == ["emotional_distress"]
    assert warnings[0]["description"].startswith("1 message expresses")   # Rahul's negated reassurance is not distress
    assert result["summary"]["health_score"] <= 95
    assert result["summary"]["overall_health"] == "healthy"
