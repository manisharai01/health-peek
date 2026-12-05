import React from 'react';
import './SupportResources.css';

// Shown only if the server sent no resources (e.g. an older backend)
export const FALLBACK_RESOURCES = [
  {
    name: 'Tele-MANAS (India)',
    contact: '14416',
    description: 'Free, 24x7 mental health support from the Government of India. Also 1-800-891-4416.',
    region: 'India',
    url: 'https://telemanas.mohfw.gov.in',
  },
  {
    name: 'iCall (India)',
    contact: '9152987821',
    description: 'Free counselling by trained professionals (Mon–Sat).',
    region: 'India',
    url: 'https://icallhelpline.org',
  },
  {
    name: '988 Suicide & Crisis Lifeline (US)',
    contact: '988',
    description: 'Call or text 988, any time.',
    region: 'United States',
    url: 'https://988lifeline.org',
  },
  {
    name: 'Find a helpline',
    contact: null,
    description: 'Free, confidential helplines in your country.',
    region: 'International',
    url: 'https://findahelpline.com',
  },
];

const telHref = (contact) => {
  if (!contact) return null;
  const digits = String(contact).replace(/[^\d+]/g, '');
  return digits.replace(/\D/g, '').length >= 3 ? `tel:${digits}` : null;
};

const safeUrl = (url) => (typeof url === 'string' && /^https?:\/\//i.test(url) ? url : null);

/**
 * Calm support card listing helplines. `level` is the analysis risk level
 * ('moderate' | 'high'); nothing is reported to anyone — it only offers options.
 */
const SupportResources = ({ resources, level = 'moderate', message = null, compact = false }) => {
  const list = Array.isArray(resources) && resources.length > 0 ? resources : FALLBACK_RESOURCES;
  const urgent = level === 'high';

  return (
    <div className={`support-card ${urgent ? 'support-card--urgent' : ''} ${compact ? 'support-card--compact' : ''}`} role="note">
      <div className="support-card__header">
        <span className="support-card__icon" aria-hidden="true">💜</span>
        <div>
          <h4 className="support-card__title">
            {urgent ? "You don't have to go through this alone" : 'Support is available'}
          </h4>
          <p className="support-card__text">
            {message || (urgent
              ? "If you're thinking about harming yourself or feel unsafe, please reach out to someone right now. Free, confidential help is available."
              : 'It sounds like things have been heavy lately. Talking to someone you trust or a counsellor can really help.')}
          </p>
        </div>
      </div>

      <ul className="support-card__list">
        {list.map((r, i) => {
          const tel = telHref(r.contact);
          const url = safeUrl(r.url);
          return (
            <li key={`${r.name}-${i}`} className="support-card__item">
              <div className="support-card__item-main">
                <strong>{r.name}</strong>
                {r.region && <span className="support-card__region">{r.region}</span>}
              </div>
              {r.description && <p className="support-card__desc">{r.description}</p>}
              <div className="support-card__actions">
                {tel && (
                  <a className="support-card__call" href={tel}>
                    📞 {r.contact}
                  </a>
                )}
                {url && (
                  <a className="support-card__link" href={url} target="_blank" rel="noopener noreferrer">
                    Visit website ↗
                  </a>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      <p className="support-card__footer">
        In immediate danger? Call your local emergency number (112 in India, 911 in the US).
      </p>
    </div>
  );
};

export default SupportResources;
