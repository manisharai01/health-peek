import React from 'react';
import './SuggestionCard.css';

const safeExternalUrl = (url) => (typeof url === 'string' && /^https?:\/\//i.test(url.trim()) ? url.trim() : null);

const SuggestionCard = ({ suggestion, onLearnMore }) => {
  if (!suggestion) return null;
  const externalUrl = safeExternalUrl(suggestion.external_url);
  const canOpenBlog = !!(suggestion.blog_id && onLearnMore);
  const priority = String(suggestion.priority || 'low').toLowerCase();

  const handleLearnMoreClick = () => {
    if (canOpenBlog) {
      onLearnMore(suggestion.blog_id);
    } else if (externalUrl) {
      window.open(externalUrl, '_blank', 'noopener,noreferrer');
    }
  };

  return (
    <div className={`suggestion-card ${suggestion.category || ''}`}>
      <div className="suggestion-header">
        <h3>{suggestion.title}</h3>
        <span className={`priority-badge ${priority}`}>
          {priority === 'critical' && '⚠️ '}
          {priority}
        </span>
      </div>
      <p>{suggestion.description}</p>
      {(canOpenBlog || externalUrl) && (
        <button
          type="button"
          className="learn-more-btn"
          onClick={handleLearnMoreClick}
          title={canOpenBlog ? 'Read full article' : 'Opens in a new tab'}
        >
          {canOpenBlog ? 'Read Article →' : 'Learn More ↗'}
        </button>
      )}
    </div>
  );
};

export const NoSuggestionsCard = () => (
  <div className="no-suggestions">
    <h3>Start Your Mental Health Journey</h3>
    <p>Analyze some messages to receive personalized suggestions based on your emotional patterns.</p>
  </div>
);

export default SuggestionCard;
