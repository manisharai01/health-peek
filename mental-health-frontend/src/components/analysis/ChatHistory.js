import React, { useCallback, useEffect, useState } from 'react';
import { analysisService } from '../../services';
import { ErrorAlert, LoadingSpinner, ConfirmDialog } from '../common';
import ChatAnalysisResults, { HEALTH_COLORS, chatFormatName, normalizeHealth, healthLabel } from './ChatAnalysisResults';
import './ChatHistory.css';

const ALL_LIMIT = 100;

const formatDate = (value) => {
  if (!value) return 'Unknown date';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Unknown date';
  return `${date.toLocaleDateString()} ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
};

const formatNumber = (value) => (typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString() : '0');

const ChatHistory = ({ maxItems = 3, refreshTrigger = 0 }) => {
  const [chatHistory, setChatHistory] = useState([]);
  const [total, setTotal] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [showAll, setShowAll] = useState(false);
  const [selectedChat, setSelectedChat] = useState(null);
  const [pendingDelete, setPendingDelete] = useState(null);
  const [deletingChatId, setDeletingChatId] = useState(null);

  const loadChatHistory = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const response = await analysisService.getChatAnalysisHistory(showAll ? ALL_LIMIT : maxItems);
      const analyses = Array.isArray(response?.analyses) ? response.analyses : [];
      setChatHistory(analyses);
      setTotal(typeof response?.total === 'number' ? response.total : analyses.length);
    } catch (err) {
      setError(err?.message || 'Could not load your chat analyses.');
    } finally {
      setIsLoading(false);
    }
  }, [maxItems, showAll]);

  useEffect(() => {
    loadChatHistory();
  }, [loadChatHistory, refreshTrigger]);

  // Close the detail view with Escape
  useEffect(() => {
    if (!selectedChat) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') setSelectedChat(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedChat]);

  const confirmDelete = async () => {
    const chat = pendingDelete;
    setPendingDelete(null);
    if (!chat) return;
    setDeletingChatId(chat.id);
    setError(null);
    try {
      const result = await analysisService.deleteChatImport(chat.id);
      const removed = result?.deleted_messages;
      setNotice(
        typeof removed === 'number'
          ? `Chat analysis deleted (${removed.toLocaleString()} messages removed from your dashboard).`
          : 'Chat analysis deleted.'
      );
      if (selectedChat?.id === chat.id) setSelectedChat(null);
      await loadChatHistory();
    } catch (err) {
      setError(err?.message || 'Could not delete that chat analysis.');
    } finally {
      setDeletingChatId(null);
    }
  };

  const hasMore = !showAll && total > chatHistory.length;
  const canCollapse = showAll && chatHistory.length > maxItems;

  return (
    <div className="chat-history">
      <h3>📱 Recent Chat Analyses</h3>

      {error && <ErrorAlert error={error} onClose={() => setError(null)} />}
      {notice && <ErrorAlert type="success" error={notice} onClose={() => setNotice(null)} />}

      {isLoading && chatHistory.length === 0 ? (
        <LoadingSpinner message="Loading chat history…" />
      ) : chatHistory.length === 0 ? (
        !error && (
          <div className="empty-chat-history">
            <p>No chat imports yet. Import a conversation above to see its analysis here.</p>
          </div>
        )
      ) : (
        <div className="chat-history-list">
          {chatHistory.map((chat, index) => {
            const analysis = chat.analysis || {};
            const health = normalizeHealth(analysis.summary?.overall_health || analysis.red_flags?.overall_health);
            const score = analysis.summary?.health_score;
            const participants = analysis.participants ? Object.values(analysis.participants).filter(Boolean) : [];
            return (
              <div key={chat.id || index} className="chat-history-item">
                <button
                  type="button"
                  className="chat-history-open"
                  onClick={() => setSelectedChat(chat)}
                  title="View the full analysis"
                >
                  <div className="chat-history-header">
                    <span className="chat-format-badge">{chatFormatName(chat.format_detected || analysis.format_detected || 'chat')}</span>
                    <span className="chat-messages-count">{formatNumber(chat.total_messages)} messages</span>
                    {health && (
                      <span className="chat-health-badge" style={{ backgroundColor: HEALTH_COLORS[health] }}>
                        {healthLabel(health)}
                        {typeof score === 'number' ? ` · ${Math.round(score)}/100` : ''}
                      </span>
                    )}
                  </div>

                  <div className="chat-history-meta">
                    <span className="chat-timestamp">{formatDate(chat.created_at)}</span>
                    {typeof analysis.conversation_period?.duration_days === 'number' && (
                      <span className="chat-duration">
                        {formatNumber(analysis.conversation_period.duration_days)}{' '}
                        {analysis.conversation_period.duration_days === 1 ? 'day' : 'days'}
                      </span>
                    )}
                    {analysis.summary?.your_name && (
                      <span className="chat-duration">You: {analysis.summary.your_name}</span>
                    )}
                  </div>

                  {participants.length > 0 && (
                    <div className="chat-participants">
                      {participants.slice(0, 6).map((p, idx) => (
                        <span key={idx} className="participant-tag">
                          {p.name} ({formatNumber(p.message_count)})
                        </span>
                      ))}
                      {participants.length > 6 && <span className="participant-tag">+{participants.length - 6} more</span>}
                    </div>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => setPendingDelete(chat)}
                  disabled={deletingChatId === chat.id}
                  className="delete-chat-button"
                  title="Delete this chat analysis"
                  aria-label="Delete this chat analysis"
                >
                  {deletingChatId === chat.id ? '⏳' : '🗑️'}
                </button>
              </div>
            );
          })}
        </div>
      )}

      {(hasMore || canCollapse) && (
        <div className="chat-history-footer">
          <button
            type="button"
            className="view-all-chats-button"
            onClick={() => setShowAll((v) => !v)}
            disabled={isLoading}
          >
            {isLoading ? 'Loading…' : showAll ? 'Show less' : `View all ${formatNumber(total)} chat analyses`}
          </button>
        </div>
      )}

      <ConfirmDialog
        isOpen={!!pendingDelete}
        title="Delete this chat analysis?"
        message="This removes the analysis and the messages it added to your dashboard. This cannot be undone."
        confirmText="Delete"
        type="danger"
        onConfirm={confirmDelete}
        onCancel={() => setPendingDelete(null)}
      />

      {selectedChat && (
        <div className="chat-detail-modal-overlay" onClick={() => setSelectedChat(null)}>
          <div
            className="chat-detail-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Chat analysis details"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <h2>📊 Chat Analysis Details</h2>
              <button type="button" className="modal-close-btn" onClick={() => setSelectedChat(null)} aria-label="Close">
                ✕
              </button>
            </div>

            <div className="modal-content">
              <ChatAnalysisResults
                analysis={selectedChat.analysis}
                formatDetected={selectedChat.format_detected}
                totalMessages={selectedChat.total_messages}
              />
              <div className="modal-footer">
                <button type="button" className="close-modal-btn" onClick={() => setSelectedChat(null)}>
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default ChatHistory;
