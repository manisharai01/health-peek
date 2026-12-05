import React from 'react';
import SupportResources from '../common/SupportResources';
import { languageName } from '../../constants/languages';
import './AnalysisResultCard.css';

const SENTIMENTS = {
  positive: { label: 'Positive', emoji: '😊' },
  negative: { label: 'Negative', emoji: '😔' },
  neutral: { label: 'Neutral', emoji: '😐' },
};

const RISKS = {
  none: { label: 'No concerns', tone: 'ok', hint: 'Nothing worrying stood out in this message.' },
  low: { label: 'Low', tone: 'ok', hint: 'Some everyday stress or sadness — a normal part of life.' },
  moderate: { label: 'Moderate', tone: 'warn', hint: 'There are signs of distress. Be gentle with yourself.' },
  high: { label: 'High', tone: 'alert', hint: 'This message shows signs of serious distress.' },
};

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const capitalize = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '');
const pct = (v) => `${Math.round(Math.max(0, Math.min(1, v)) * 100)}%`;

/** Result of one analysed message (typed or spoken), with a support card when it matters. */
const AnalysisResultCard = ({ result, title = 'Analysis Results', transcript = null }) => {
  if (!result) return null;

  const sentimentKey = String(result.sentiment || '').toLowerCase();
  const sentiment = SENTIMENTS[sentimentKey];
  const confidence = isNum(result.confidence) ? result.confidence : null;
  const compound = isNum(result.scores?.compound) ? Math.max(-1, Math.min(1, result.scores.compound)) : null;
  const riskKey = String(result.risk?.level || '').toLowerCase();
  const risk = RISKS[riskKey];
  const showSupport = riskKey === 'moderate' || riskKey === 'high';
  const emotions = Object.entries(result.emotions && typeof result.emotions === 'object' ? result.emotions : {})
    .filter(([name, value]) => isNum(value) && value > 0.01 && name)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6);
  const language = languageName(result.language);
  const emoji = result.emoji_analysis && result.emoji_analysis.sentiment ? result.emoji_analysis : null;

  return (
    <section className="arc" aria-live="polite">
      <h3 className="arc-title">{title}</h3>

      {transcript && (
        <blockquote className="arc-transcript">
          <span className="arc-transcript-label">What we heard</span>
          &ldquo;{transcript}&rdquo;
        </blockquote>
      )}

      <div className="arc-tiles">
        <div className={`arc-tile sentiment-${sentimentKey || 'unknown'}`}>
          <span className="arc-tile-label">Overall mood</span>
          <span className="arc-tile-value">
            {sentiment ? `${sentiment.emoji} ${sentiment.label}` : capitalize(sentimentKey) || 'Unknown'}
          </span>
          {confidence !== null && <span className="arc-tile-sub">{pct(confidence)} confident</span>}
        </div>

        {compound !== null && (
          <div className="arc-tile">
            <span className="arc-tile-label">Mood score</span>
            <span className="arc-tile-value">{compound > 0 ? '+' : ''}{compound.toFixed(2)}</span>
            <div className="arc-gauge" aria-hidden="true">
              <span className="arc-gauge-marker" style={{ left: `${((compound + 1) / 2) * 100}%` }} />
            </div>
            <span className="arc-tile-sub">from −1 (very low) to +1 (very good)</span>
          </div>
        )}

        {risk && (
          <div className={`arc-tile risk-${risk.tone}`}>
            <span className="arc-tile-label">Wellbeing check</span>
            <span className="arc-tile-value">{risk.label}</span>
            <span className="arc-tile-sub">{risk.hint}</span>
          </div>
        )}
      </div>

      {emotions.length > 0 && (
        <div className="arc-emotions">
          <h4>Emotions noticed</h4>
          {emotions.map(([name, value]) => (
            <div key={name} className="arc-emotion">
              <span className="arc-emotion-name">{capitalize(name)}</span>
              <div className="arc-emotion-bar">
                <div className="arc-emotion-fill" style={{ width: pct(value) }} />
              </div>
              <span className="arc-emotion-value">{pct(value)}</span>
            </div>
          ))}
        </div>
      )}

      {(language || emoji) && (
        <p className="arc-meta">
          {language && <>Language: <strong>{language}</strong></>}
          {language && emoji && ' · '}
          {emoji && (
            <>
              Emoji tone: <strong>{capitalize(String(emoji.sentiment))}</strong>
              {isNum(emoji.confidence) ? ` (${pct(emoji.confidence)})` : ''}
            </>
          )}
        </p>
      )}

      {showSupport && (
        <SupportResources resources={result.support_resources} level={riskKey} message={result.risk?.message || null} />
      )}
    </section>
  );
};

export default AnalysisResultCard;
