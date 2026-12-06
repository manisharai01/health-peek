import React from 'react';
import SupportResources from '../common/SupportResources';
import './ChatImport.css';

const HEALTH_LABELS = {
  healthy: 'Healthy',
  moderate: 'Moderate',
  concerning: 'Concerning',
  unhealthy: 'Unhealthy',
};

export const HEALTH_COLORS = {
  healthy: '#16a34a',
  moderate: '#d97706',
  concerning: '#ea580c',
  unhealthy: '#dc2626',
};

/** One of healthy | moderate | concerning | unhealthy, or null. */
export const normalizeHealth = (value) => {
  const key = String(value || '').toLowerCase();
  return HEALTH_LABELS[key] ? key : null;
};

export const healthLabel = (value) => HEALTH_LABELS[normalizeHealth(value)] || 'Unknown';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const formatNumber = (v) => (isNum(v) ? v.toLocaleString() : '0');
const percent = (ratio) => `${(isNum(ratio) ? ratio * 100 : 0).toFixed(1)}%`;
const widthOf = (value, max) => `${max > 0 && isNum(value) ? Math.min(100, Math.max(0, (value / max) * 100)) : 0}%`;
const titleCase = (s) => String(s || '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

const FORMAT_NAMES = { whatsapp: 'WhatsApp', telegram: 'Telegram', discord: 'Discord', generic: 'Plain text', unknown: 'Chat' };

/** Display name for a detected chat format ("whatsapp" → "WhatsApp"). */
export const chatFormatName = (format) => FORMAT_NAMES[String(format || '').toLowerCase()] || titleCase(format);

const formatDuration = (minutes) => {
  if (!isNum(minutes)) return 'N/A';
  if (minutes < 1) return '< 1 min';
  if (minutes < 60) return `${Math.round(minutes)} min`;
  if (minutes < 1440) return `${(minutes / 60).toFixed(1)} hrs`;
  return `${(minutes / 1440).toFixed(1)} days`;
};

// The server sends "HH:00"; older saved analyses may hold a bare hour number
const formatHour = (hour) => {
  if (isNum(hour)) return `${String(hour).padStart(2, '0')}:00`;
  const text = String(hour ?? '');
  return /^\d{1,2}$/.test(text) ? `${text.padStart(2, '0')}:00` : text;
};

const formatDate = (value) => {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleDateString();
};

const SENTIMENT_LABELS = { positive: '😊 Positive', negative: '😔 Negative', neutral: '😐 Neutral', mixed: '🔀 Mixed' };

const FlagList = ({ title, items }) => {
  if (!Array.isArray(items) || items.length === 0) return null;
  return (
    <div className="flags-section">
      <h5>{title} ({items.length}):</h5>
      {items.map((flag, idx) => (
        <div key={idx} className={`flag-item ${flag?.severity || ''}`}>
          <div className="flag-header">
            <span className="flag-type">{titleCase(flag?.type || 'Note')}</span>
            {flag?.severity && <span className={`severity-badge ${flag.severity}`}>{flag.severity}</span>}
          </div>
          {flag?.description && <p className="flag-description">{flag.description}</p>}
          {flag?.suggestion && <p className="flag-suggestion">💡 {flag.suggestion}</p>}
        </div>
      ))}
    </div>
  );
};

/** Full result view for a chat analysis (used after an import and in Chat History). */
const ChatAnalysisResults = ({ analysis, formatDetected, totalMessages }) => {
  if (!analysis || typeof analysis !== 'object') {
    return <div className="info-badge">This analysis has no details to show.</div>;
  }

  const summary = analysis.summary && typeof analysis.summary === 'object' ? analysis.summary : null;
  const redFlags = analysis.red_flags && typeof analysis.red_flags === 'object' ? analysis.red_flags : null;
  const health = normalizeHealth(summary?.overall_health || redFlags?.overall_health);
  const participants = analysis.participants && typeof analysis.participants === 'object'
    ? Object.values(analysis.participants).filter(Boolean)
    : [];
  const you = participants.find((p) => p.role === 'you');
  const yourName = summary?.your_name || you?.name || null;
  const basic = analysis.basic_stats || null;
  const patterns = analysis.messaging_patterns || null;
  const engagement = analysis.engagement_metrics || null;
  const sentiment = analysis.sentiment_analysis && typeof analysis.sentiment_analysis === 'object'
    ? Object.entries(analysis.sentiment_analysis).filter(([, s]) => s && typeof s === 'object')
    : [];
  const emojiStats = analysis.emoji_stats && typeof analysis.emoji_stats === 'object'
    ? Object.entries(analysis.emoji_stats).filter(([, s]) => s && typeof s === 'object')
    : [];
  const crisisCount = isNum(summary?.crisis_messages) ? summary.crisis_messages : 0;
  const yourCrisis = yourName && isNum(analysis.sentiment_analysis?.[yourName]?.crisis_messages)
    ? analysis.sentiment_analysis[yourName].crisis_messages
    : 0;
  const hasTimestamps = summary ? summary.has_timestamps !== false : true;
  const period = analysis.conversation_period;
  const periodStart = formatDate(period?.start);
  const periodEnd = formatDate(period?.end);
  const lang = analysis.language_info;
  const format = analysis.format_detected || formatDetected;
  const analyzedCount = isNum(analysis.total_messages_analyzed) ? analysis.total_messages_analyzed : totalMessages;

  const perParticipant = basic?.messages_per_participant && typeof basic.messages_per_participant === 'object'
    ? Object.entries(basic.messages_per_participant)
    : [];
  const perParticipantTotal = perParticipant.reduce((sum, [, n]) => sum + (isNum(n) ? n : 0), 0);
  const hours = Array.isArray(patterns?.most_active_hours) ? patterns.most_active_hours.slice(0, 6) : [];
  const days = Array.isArray(patterns?.most_active_days) ? patterns.most_active_days.slice(0, 5) : [];
  const weekdays = patterns?.day_of_week_distribution && typeof patterns.day_of_week_distribution === 'object'
    ? Object.entries(patterns.day_of_week_distribution).filter(([, n]) => isNum(n))
    : [];
  const weekdayMax = weekdays.reduce((max, [, n]) => Math.max(max, n), 0);
  const responseTimes = engagement?.response_time_analysis && typeof engagement.response_time_analysis === 'object'
    ? Object.entries(engagement.response_time_analysis).filter(([, t]) => t && typeof t === 'object')
    : [];
  const initiations = engagement?.conversation_initiations && typeof engagement.conversation_initiations === 'object'
    ? Object.entries(engagement.conversation_initiations).filter(([, n]) => isNum(n))
    : [];
  const initiationTotal = initiations.reduce((sum, [, n]) => sum + n, 0);
  const backAndForth = engagement?.back_and_forth_metrics;
  const totalFlags = isNum(redFlags?.total_red_flags) ? redFlags.total_red_flags : (redFlags?.red_flags || []).length;
  const totalWarnings = isNum(redFlags?.total_warnings) ? redFlags.total_warnings : (redFlags?.warnings || []).length;

  return (
    <div className="chat-analysis-body">
      {summary && (
        <div className={`result-card summary-card ${health || ''}`}>
          <div className="summary-top">
            {isNum(summary.health_score) && (
              <div
                className="health-score-ring"
                style={{ borderColor: HEALTH_COLORS[health] || '#6b7280' }}
                aria-label={`Communication health score ${Math.round(summary.health_score)} out of 100`}
              >
                <span>
                  <span className="health-score-value">{Math.round(summary.health_score)}</span>
                  <span className="health-score-max">/100</span>
                </span>
              </div>
            )}
            <div className="summary-text">
              <h4>💬 Conversation summary</h4>
              {health && <div className={`health-badge ${health}`}>Overall: {healthLabel(health)}</div>}
              <p className="summary-line">
                {yourName
                  ? <>Analyzed as <strong>{yourName}</strong>.</>
                  : <>You weren&apos;t identified in this chat, so results describe everyone.</>}
                {' '}
                {isNum(summary.saved_to_dashboard) && summary.saved_to_dashboard > 0
                  ? `${formatNumber(summary.saved_to_dashboard)} of your messages were added to your dashboard.`
                  : 'Nothing was added to your dashboard.'}
              </p>
              {!hasTimestamps && (
                <p className="summary-note">This chat has no timestamps, so time-based patterns are not available.</p>
              )}
            </div>
          </div>
          {Array.isArray(summary.insights) && summary.insights.length > 0 && (
            <ul className="chat-insights">
              {summary.insights.map((insight, idx) => (
                <li key={idx}>{insight}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {crisisCount > 0 && (
        <SupportResources
          level={yourCrisis > 0 ? 'high' : 'moderate'}
          message={
            yourCrisis > 0
              ? 'Some of your messages mention feeling unsafe or wanting to hurt yourself. You deserve support — please consider reaching out to one of these free, confidential services.'
              : 'Some messages in this chat mention self-harm or feeling unsafe. If you or someone in this chat is struggling, these free services can help.'
          }
        />
      )}

      <div className="info-badge">
        {format && <>Detected format: <strong>{chatFormatName(format)}</strong> · </>}
        Messages analyzed: <strong>{formatNumber(analyzedCount)}</strong>
        {lang && (lang.native_name || lang.language_name) && (
          <>
            {' '}· Language: <strong>{lang.native_name || lang.language_name}</strong>
            {lang.detected_language === 'hinglish' && <span className="language-tag hinglish"> 💬 Hinglish</span>}
          </>
        )}
      </div>

      {(periodStart || isNum(period?.duration_days)) && (
        <div className="result-card">
          <h4>📅 Conversation Period</h4>
          <div className="period-info">
            {isNum(period?.duration_days) && (
              <div><strong>Duration:</strong> {formatNumber(period.duration_days)} {period.duration_days === 1 ? 'day' : 'days'}</div>
            )}
            {periodStart && <div className="date-range">{periodStart} → {periodEnd || periodStart}</div>}
          </div>
        </div>
      )}

      {participants.length > 0 && (
        <div className="result-card">
          <h4>👥 Participants</h4>
          <div className="participants-list">
            {participants.map((p, idx) => (
              <div key={`${p.name}-${idx}`} className="participant-item">
                <span className={`participant-badge ${p.role === 'you' ? 'you' : 'other'}`}>
                  {p.role === 'you' ? '👤 You' : '👤 Other'}
                </span>
                <strong>{p.name}</strong>
                <span className="msg-count">{formatNumber(p.message_count)} messages</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {basic && (
        <div className="result-card">
          <h4>📈 Basic Statistics</h4>
          <div className="stats-grid">
            <div className="stat-item">
              <div className="stat-value">{formatNumber(basic.total_messages)}</div>
              <div className="stat-label">Total messages</div>
            </div>
            <div className="stat-item">
              <div className="stat-value">{isNum(basic.average_message_length) ? Math.round(basic.average_message_length) : 0}</div>
              <div className="stat-label">Avg length (chars)</div>
            </div>
            <div className="stat-item">
              <div className="stat-value">{formatNumber(basic.longest_message?.length)}</div>
              <div className="stat-label">Longest message</div>
            </div>
            {isNum(basic.media_messages) && basic.media_messages > 0 && (
              <div className="stat-item">
                <div className="stat-value">{formatNumber(basic.media_messages)}</div>
                <div className="stat-label">Media messages</div>
              </div>
            )}
          </div>

          {perParticipant.length > 0 && (
            <div className="message-distribution">
              <h5>Messages per participant</h5>
              {perParticipant.map(([name, count]) => (
                <div key={name} className="distribution-bar">
                  <span className="name">{name}</span>
                  <div className="bar-container">
                    <div className="bar-fill" style={{ width: widthOf(count, perParticipantTotal) }} />
                  </div>
                  <span className="count">{formatNumber(count)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {hasTimestamps && (hours.length > 0 || weekdays.length > 0 || days.length > 0) && (
        <div className="result-card">
          <h4>⏰ Messaging Patterns</h4>

          {hours.length > 0 && (
            <div className="pattern-section">
              <h5>Most active hours</h5>
              <div className="hours-list">
                {hours.map((h, idx) => (
                  <span key={idx} className="hour-badge">
                    🕐 {formatHour(h?.hour)} ({formatNumber(h?.count)} msgs)
                  </span>
                ))}
              </div>
            </div>
          )}

          {days.length > 0 && (
            <div className="pattern-section">
              <h5>Busiest days</h5>
              <div className="hours-list">
                {days.map((d, idx) => (
                  <span key={idx} className="hour-badge">
                    📆 {formatDate(d?.date) || d?.date} ({formatNumber(d?.count)} msgs)
                  </span>
                ))}
              </div>
            </div>
          )}

          {weekdays.length > 0 && (
            <div className="pattern-section">
              <h5>Day of week activity</h5>
              <div className="day-bars">
                {weekdays.map(([day, count]) => (
                  <div key={day} className="day-bar">
                    <span className="day-name">{day}</span>
                    <div className="bar-container">
                      <div className="bar-fill" style={{ width: widthOf(count, weekdayMax) }} />
                    </div>
                    <span className="count">{formatNumber(count)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {(responseTimes.length > 0 || initiations.length > 0 || backAndForth) && (
        <div className="result-card">
          <h4>💬 Engagement</h4>

          {hasTimestamps && responseTimes.length > 0 && (
            <div className="engagement-section">
              <h5>Response times</h5>
              {responseTimes.map(([name, times]) => (
                <div key={name} className="response-item">
                  <strong>{name}:</strong>
                  <span>Average {formatDuration(times.average_minutes)}</span>
                  {isNum(times.median_minutes) && <span>Typical {formatDuration(times.median_minutes)}</span>}
                  <span>Fastest {formatDuration(times.fastest_minutes)}</span>
                </div>
              ))}
            </div>
          )}

          {initiations.length > 0 && initiationTotal > 0 && (
            <div className="engagement-section">
              <h5>Who starts conversations</h5>
              <div className="initiation-bars">
                {initiations.map(([name, count]) => (
                  <div key={name} className="initiation-bar">
                    <span className="name">{name}</span>
                    <div className="bar-container">
                      <div className="bar-fill" style={{ width: widthOf(count, initiationTotal) }} />
                    </div>
                    <span className="count">{formatNumber(count)}×</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {backAndForth && typeof backAndForth === 'object' && (
            <div className="engagement-section">
              <h5>Back-and-forth</h5>
              <div className="metric-row">
                {isNum(backAndForth.total_exchanges) && <span>Exchanges: {formatNumber(backAndForth.total_exchanges)}</span>}
                {isNum(backAndForth.average_exchange_length) && (
                  <span>Avg length: {backAndForth.average_exchange_length.toFixed(1)} messages</span>
                )}
                {isNum(backAndForth.longest_exchange) && <span>Longest: {formatNumber(backAndForth.longest_exchange)} messages</span>}
              </div>
            </div>
          )}
        </div>
      )}

      {sentiment.length > 0 && (
        <div className="result-card">
          <h4>😊 Sentiment &amp; Emotions</h4>
          {sentiment.map(([name, s]) => (
            <div key={name} className="sentiment-section">
              <div className="sentiment-heading">
                <h5>{name}{yourName && name === yourName ? ' (you)' : ''}</h5>
                {s.overall && (
                  <span className={`sentiment-chip ${s.overall}`}>{SENTIMENT_LABELS[s.overall] || titleCase(s.overall)}</span>
                )}
                {isNum(s.average_score) && (
                  <span className="score-chip" title="Average mood score from -1 (very negative) to +1 (very positive)">
                    Mood score {s.average_score > 0 ? '+' : ''}{s.average_score.toFixed(2)}
                  </span>
                )}
              </div>
              <div className="sentiment-bars">
                {['positive', 'neutral', 'negative'].map((key) => (
                  <div key={key} className={`sentiment-bar ${key}`}>
                    <span>{titleCase(key)}</span>
                    <div className="bar-container">
                      <div className={`bar-fill ${key}`} style={{ width: widthOf(s[`${key}_ratio`], 1) }} />
                    </div>
                    <span>{percent(s[`${key}_ratio`])}</span>
                  </div>
                ))}
              </div>
              {Array.isArray(s.top_emotions) && s.top_emotions.length > 0 && (
                <div className="emotion-chips">
                  {s.top_emotions.slice(0, 5).map((e, idx) => (
                    <span key={idx} className="emotion-chip">
                      {titleCase(e?.emotion)} {isNum(e?.share) ? `${Math.round(e.share * 100)}%` : ''}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {emojiStats.length > 0 && (
        <div className="result-card">
          <h4>😀 Emoji Usage</h4>
          {emojiStats.map(([name, stats]) => (
            <div key={name} className="emoji-section">
              <h5>{name}</h5>
              <div className="emoji-stats">
                <span>{formatNumber(stats.total_emojis)} emojis</span>
                {isNum(stats.emojis_per_message) && <span>{stats.emojis_per_message.toFixed(2)} per message</span>}
              </div>
              {Array.isArray(stats.most_used_emojis) && stats.most_used_emojis.length > 0 && (
                <div className="emoji-list">
                  {stats.most_used_emojis.slice(0, 10).map((e, idx) => (
                    <span key={idx} className="emoji-item">
                      {e?.emoji} <small>×{formatNumber(e?.count)}</small>
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {redFlags && (
        <div className={`result-card red-flags ${health || ''}`}>
          <h4>🚩 Communication Health</h4>
          {health && <div className={`health-badge ${health}`}>Overall: {healthLabel(health)}</div>}
          <FlagList title="⚠️ Red flags" items={redFlags.red_flags} />
          <FlagList title="⚡ Warnings" items={redFlags.warnings} />
          {totalFlags === 0 && totalWarnings === 0 && (
            <div className="no-flags">
              <p>✅ No significant issues detected in these conversation patterns.</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default ChatAnalysisResults;
