import React, { useEffect, useState } from 'react';
import { useAnalysis } from '../../context/AnalysisContext';
import { analysisService } from '../../services';
import { ErrorAlert, ConfirmDialog } from '../common';
import '../common/SkeletonLoader.css';
import './AnalysisHistory.css';

const pad = (n) => String(n).padStart(2, '0');
// Today's date in the user's own time zone (not UTC), as YYYY-MM-DD
const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
// "YYYY-MM-DD" → readable local date without the UTC shift of new Date("YYYY-MM-DD")
const formatDay = (ymd) => {
  const [y, m, d] = String(ymd || '').split('-').map(Number);
  if (!y || !m || !d) return ymd;
  return new Date(y, m - 1, d).toLocaleDateString();
};

const formatTimestamp = (timestamp) => {
  if (!timestamp) return 'Unknown time';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return 'Unknown time';
  return `${date.toLocaleDateString()} ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
};

const SENTIMENT_ICONS = { positive: '😊', negative: '😞', neutral: '😐' };
const SENTIMENT_COLORS = { positive: '#16a34a', negative: '#dc2626', neutral: '#6b7280' };

const topEmotions = (emotions) => {
  if (!emotions || typeof emotions !== 'object') return [];
  return Object.entries(emotions)
    .filter(([name, value]) => name !== 'neutral' && typeof value === 'number' && value >= 0.05)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3);
};

const capitalize = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '');

const AnalysisHistory = ({ maxItems = 4, showTitle = true }) => {
  const { analysisHistory, isLoading, error, refreshHistory, setError } = useAnalysis();
  const [localError, setLocalError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [showAllItems, setShowAllItems] = useState(false);
  const [deletingId, setDeletingId] = useState(null);
  const [pendingDeleteId, setPendingDeleteId] = useState(null);
  const [showDayDelete, setShowDayDelete] = useState(false);
  const [deleteDay, setDeleteDay] = useState(localToday);
  const [confirmDayDelete, setConfirmDayDelete] = useState(false);
  const [isDeletingByDate, setIsDeletingByDate] = useState(false);

  // Fetch fresh history each time the list is shown
  useEffect(() => {
    refreshHistory();
  }, [refreshHistory]);

  const handleDelete = async () => {
    const analysisId = pendingDeleteId;
    setPendingDeleteId(null);
    if (!analysisId) return;
    setDeletingId(analysisId);
    setLocalError(null);
    try {
      await analysisService.deleteAnalysis(analysisId);
      setNotice('Analysis deleted.');
      await refreshHistory();
    } catch (err) {
      setLocalError(err?.message || 'Could not delete that analysis.');
    } finally {
      setDeletingId(null);
    }
  };

  const handleDeleteByDate = async () => {
    setConfirmDayDelete(false);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(deleteDay)) {
      setLocalError('Please pick a valid date.');
      return;
    }
    setIsDeletingByDate(true);
    setLocalError(null);
    try {
      const result = await analysisService.deleteAnalysesByDate(deleteDay);
      const count = typeof result?.deleted_count === 'number' ? result.deleted_count : 0;
      setNotice(
        count > 0
          ? `Deleted ${count} ${count === 1 ? 'analysis' : 'analyses'} from ${formatDay(deleteDay)}.`
          : `There were no analyses on ${formatDay(deleteDay)}.`
      );
      setShowDayDelete(false);
      await refreshHistory();
    } catch (err) {
      setLocalError(err?.message || 'Could not delete analyses for that day.');
    } finally {
      setIsDeletingByDate(false);
    }
  };

  const list = Array.isArray(analysisHistory) ? analysisHistory : [];
  const hasHistory = list.length > 0;
  const displayHistory = showAllItems ? list : list.slice(0, maxItems);
  const shownError = localError || error;

  return (
    <div className="analysis-history">
      <div className="history-title-row">
        {showTitle && <h3>Recent Analysis</h3>}
        {hasHistory && (
          <button
            type="button"
            className="history-day-toggle"
            onClick={() => setShowDayDelete((v) => !v)}
            disabled={isDeletingByDate}
          >
            🗓️ {showDayDelete ? 'Cancel' : 'Delete a day'}
          </button>
        )}
      </div>

      {showDayDelete && (
        <div className="history-day-delete">
          <label htmlFor="history-delete-day">Delete every message and voice analysis from</label>
          <input
            id="history-delete-day"
            type="date"
            value={deleteDay}
            max={localToday()}
            onChange={(e) => setDeleteDay(e.target.value)}
            disabled={isDeletingByDate}
          />
          <button
            type="button"
            className="history-day-delete-btn"
            onClick={() => setConfirmDayDelete(true)}
            disabled={isDeletingByDate || !deleteDay}
          >
            {isDeletingByDate ? 'Deleting…' : 'Delete'}
          </button>
        </div>
      )}

      {shownError && (
        <ErrorAlert
          error={shownError}
          onClose={() => {
            setLocalError(null);
            setError(null);
          }}
        />
      )}
      {notice && <ErrorAlert type="success" error={notice} onClose={() => setNotice(null)} />}

      {isLoading && !hasHistory && (
        <div className="history-list">
          {[1, 2, 3].map((i) => (
            <div key={i} className="history-item skeleton-card" style={{ minHeight: '88px' }}>
              <div className="skeleton skeleton-text short" style={{ height: '14px' }}></div>
              <div className="skeleton skeleton-text" style={{ height: '12px', marginTop: '10px' }}></div>
            </div>
          ))}
        </div>
      )}

      {!isLoading && !hasHistory && !shownError && (
        <div className="empty-history">
          <p>No analyses yet. Share how you&apos;re feeling above to see your insights here.</p>
        </div>
      )}

      {hasHistory && (
        <div className="history-list">
          {displayHistory.map((entry, index) => {
            const id = entry.analysis_id || entry.id;
            const sentiment = String(entry.sentiment || '').toLowerCase();
            const emotions = topEmotions(entry.emotions);
            const riskLevel = entry.risk?.level;
            return (
              <div key={id || index} className="history-item">
                <div className="history-header">
                  <span className="sentiment-icon" aria-hidden="true">{SENTIMENT_ICONS[sentiment] || '❓'}</span>
                  <span className="sentiment-badge" style={{ backgroundColor: SENTIMENT_COLORS[sentiment] || '#9ca3af' }}>
                    {capitalize(sentiment) || 'Unknown'}
                  </span>
                  {typeof entry.confidence === 'number' && (
                    <span className="confidence-score">{Math.round(entry.confidence * 100)}% confident</span>
                  )}
                  {entry.source === 'voice' && <span className="source-badge" title="Analyzed from a voice recording">🎤 Voice</span>}
                  {(riskLevel === 'moderate' || riskLevel === 'high') && (
                    <span className="risk-chip" title="Support resources were suggested for this entry">💜 Support suggested</span>
                  )}
                  {id && (
                    <button
                      type="button"
                      className="history-delete-btn"
                      title="Delete this analysis"
                      aria-label="Delete this analysis"
                      onClick={() => setPendingDeleteId(id)}
                      disabled={deletingId === id}
                    >
                      {deletingId === id ? '⌛' : '🗑️'}
                    </button>
                  )}
                </div>

                <div className="history-message">{entry.message || 'No message text'}</div>

                <div className="history-meta">
                  <span className="timestamp">{formatTimestamp(entry.created_at || entry.timestamp)}</span>
                  {emotions.length > 0 && (
                    <span className="history-emotions">
                      {emotions.map(([name, value]) => (
                        <span key={name} className="history-emotion">
                          {capitalize(name)} {Math.round(value * 100)}%
                        </span>
                      ))}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {hasHistory && list.length > maxItems && (
        <div className="history-footer">
          <button type="button" className="show-more-button" onClick={() => setShowAllItems((v) => !v)}>
            {showAllItems ? 'Show less' : 'Show more'}
          </button>
          <small>Showing {displayHistory.length} of {list.length} analyses</small>
        </div>
      )}

      <ConfirmDialog
        isOpen={!!pendingDeleteId}
        title="Delete this analysis?"
        message="It will be removed from your history and dashboard. This cannot be undone."
        confirmText="Delete"
        type="danger"
        onConfirm={handleDelete}
        onCancel={() => setPendingDeleteId(null)}
      />
      <ConfirmDialog
        isOpen={confirmDayDelete}
        title={`Delete all analyses from ${formatDay(deleteDay)}?`}
        message="Every single-message and voice analysis from that day (in your time zone) will be deleted. Imported chats are not affected. This cannot be undone."
        confirmText="Delete day"
        type="danger"
        onConfirm={handleDeleteByDate}
        onCancel={() => setConfirmDayDelete(false)}
      />
    </div>
  );
};

export default AnalysisHistory;
