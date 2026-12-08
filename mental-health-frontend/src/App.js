import React, { useState, useEffect, useCallback, useRef } from 'react';
import ChatForm from './ChatForm';
import { authService, dashboardService } from './services';
import AuthForm from './components/GoogleAuthButton';
import { useAuth } from './context/AuthContext';
import { useTheme } from './context/ThemeContext';
import { AnalysisProvider } from './context/AnalysisContext';
import { ErrorAlert, SupportResources } from './components/common';
import { DashboardSkeleton, MoodTrendsSkeleton, SuggestionsSkeleton } from './components/common/SkeletonLoader';
import BlogView from './components/analysis/BlogView';
import BlogPage from './components/analysis/BlogPage';
import CompanionChat from './components/companion/CompanionChat';
import SuggestionCard from './components/dashboard/SuggestionCard';
import { resizeImageToDataUrl } from './utils/image';
import './App.css';
import './dark-theme.css';

const ASSET = (name) => `${process.env.PUBLIC_URL}/assets/${name}`;

const TIME_RANGES = [
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: '90d', label: 'Last 3 months' },
  { value: 'all', label: 'All time' },
];

const NAV_ITEMS = [
  { id: 'analyze', label: 'Analyze Chat', short: 'Analyze', icon: 'analyze.png' },
  { id: 'dashboard', label: 'Dashboard', short: 'Dashboard', icon: 'dashboard.png' },
  { id: 'trends', label: 'Mood Trends & Patterns', short: 'Trends', icon: 'moodtrend.png' },
  { id: 'suggestions', label: 'Personalized Recommendations', short: 'For you', icon: 'recommendation.png' },
  { id: 'blogs', label: 'Wellbeing Articles', short: 'Articles', emoji: '📰' },
  { id: 'companion', label: 'Companion Chat', short: 'Companion', emoji: '💬' },
  { id: 'export', label: 'Export & Reports', short: 'Export', icon: 'exportreport.png' },
];

const SHARED_LINK_PARAMS = ['article', 'guide'];

/** A shared article link (see articleLink): ?article=<id> for a published post, ?guide=<id> for a built-in guide. */
const readSharedLink = () => {
  try {
    const params = new URLSearchParams(window.location.search);
    return { article: params.get('article') || null, guide: params.get('guide') || null };
  } catch {
    return { article: null, guide: null };
  }
};

/** Take the shared-link parameters out of the address bar once they have been used. */
const clearSharedLink = () => {
  try {
    const params = new URLSearchParams(window.location.search);
    if (!SHARED_LINK_PARAMS.some((p) => params.has(p))) return;
    SHARED_LINK_PARAMS.forEach((p) => params.delete(p));
    const query = params.toString();
    window.history.replaceState(
      window.history.state,
      '',
      `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`
    );
  } catch {
    /* an address bar we can't rewrite is harmless */
  }
};

const TREND_LABELS = {
  improving: { icon: '📈', text: 'Improving' },
  declining: { icon: '📉', text: 'Declining' },
  stable: { icon: '➡️', text: 'Stable' },
  insufficient_data: { icon: '⏳', text: 'Not enough data for a trend yet' },
};

const SOURCE_LABELS = { direct: '✍️ Typed', voice: '🎤 Voice', chat_import: '📥 From chats' };

const EXPORTS = {
  personal: { label: 'Personal report' },
  clinical: { label: 'Clinical summary' },
  charts: { label: 'Data charts' },
  csv: { label: 'CSV export' },
  json: { label: 'JSON export' },
};

const MAX_AVATAR_PX = 512;
const MAX_AVATAR_SOURCE_BYTES = 20 * 1024 * 1024;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const capitalize = (s) => (s ? String(s).charAt(0).toUpperCase() + String(s).slice(1) : '');

// "YYYY-MM-DD" is the user's local day: build the Date from its parts (new Date("YYYY-MM-DD") is UTC)
const parseLocalDay = (ymd) => {
  const [y, m, d] = String(ymd || '').split('-').map(Number);
  return y && m && d ? new Date(y, m - 1, d) : null;
};

// Day score from -1..1: the server's average when present, otherwise sentiment × confidence
const pointScore = (point) => {
  if (isNum(point?.averageScore)) return Math.max(-1, Math.min(1, point.averageScore));
  const confidence = isNum(point?.confidence) ? point.confidence : 0;
  if (point?.sentiment === 'positive') return confidence;
  if (point?.sentiment === 'negative') return -confidence;
  return 0;
};

const pointMood = (point) => {
  if (point?.sentiment === 'positive' || point?.sentiment === 'negative' || point?.sentiment === 'neutral') {
    return point.sentiment;
  }
  const score = pointScore(point);
  if (score > 0.05) return 'positive';
  if (score < -0.05) return 'negative';
  return 'neutral';
};

const TimeRangeSelect = ({ value, onChange, id, disabled = false }) => (
  <select id={id} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} aria-label="Time period">
    {TIME_RANGES.map((r) => (
      <option key={r.value} value={r.value}>
        {r.label}
      </option>
    ))}
  </select>
);

function AppContent() {
  const { logout, deleteAccount, user, updateUser } = useAuth();
  const { isDark, toggleTheme } = useTheme();
  // Opened from a shared article link: start on that article (kept through sign-in, used once)
  const [sharedLink] = useState(readSharedLink);
  const [sharedArticleId, setSharedArticleId] = useState(sharedLink.article);
  const [activeSection, setActiveSection] = useState(() => {
    if (sharedLink.article) return 'blogs';
    return sharedLink.guide ? 'suggestions' : 'analyze';
  });
  const [timeRange, setTimeRange] = useState('30d');

  const [dashboardData, setDashboardData] = useState(null);
  const [dashboardLoading, setDashboardLoading] = useState(false);
  const [dashboardError, setDashboardError] = useState(null);

  const [moodData, setMoodData] = useState([]);
  const [trendsLoading, setTrendsLoading] = useState(false);
  const [trendsError, setTrendsError] = useState(null);

  const [suggestions, setSuggestions] = useState([]);
  const [suggestionsLoading, setSuggestionsLoading] = useState(false);
  const [suggestionsError, setSuggestionsError] = useState(null);
  const [viewingBlog, setViewingBlog] = useState(sharedLink.guide);

  const [exportingKey, setExportingKey] = useState(null);
  const [exportStatus, setExportStatus] = useState(null);

  const [avatarPreview, setAvatarPreview] = useState(null);
  const [avatarUploading, setAvatarUploading] = useState(false);
  const [toast, setToast] = useState(null);
  const [showSignOutConfirm, setShowSignOutConfirm] = useState(false);
  const [showDeleteAccount, setShowDeleteAccount] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteError, setDeleteError] = useState('');
  const [deletingAccount, setDeletingAccount] = useState(false);

  const dashboardSeq = useRef(0);
  const trendsSeq = useRef(0);
  const suggestionsSeq = useRef(0);

  // The mood chart scrolls sideways on narrow screens: start at the most recent days
  const scrollChartToLatest = useCallback(
    (el) => {
      if (el && moodData.length > 0) el.scrollLeft = el.scrollWidth;
    },
    [moodData]
  );

  useEffect(clearSharedLink, []);

  // Success messages fade on their own; errors stay until dismissed
  useEffect(() => {
    if (!toast || toast.type !== 'success') return undefined;
    const timer = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(timer);
  }, [toast]);

  const loadDashboardData = useCallback(async () => {
    const seq = ++dashboardSeq.current;
    setDashboardLoading(true);
    setDashboardError(null);
    try {
      const data = await dashboardService.getDashboardStats(timeRange);
      if (seq === dashboardSeq.current) setDashboardData(data || null);
    } catch (err) {
      if (seq !== dashboardSeq.current) return;
      setDashboardError(err?.message || 'Could not load your dashboard.');
      setDashboardData(null);
    } finally {
      if (seq === dashboardSeq.current) setDashboardLoading(false);
    }
  }, [timeRange]);

  const loadMoodTrends = useCallback(async () => {
    const seq = ++trendsSeq.current;
    setTrendsLoading(true);
    setTrendsError(null);
    try {
      const data = await dashboardService.getMoodTrends(timeRange);
      if (seq === trendsSeq.current) setMoodData(Array.isArray(data?.trends) ? data.trends : []);
    } catch (err) {
      if (seq !== trendsSeq.current) return;
      setTrendsError(err?.message || 'Could not load your mood trends.');
      setMoodData([]);
    } finally {
      if (seq === trendsSeq.current) setTrendsLoading(false);
    }
  }, [timeRange]);

  const loadSuggestions = useCallback(async () => {
    const seq = ++suggestionsSeq.current;
    setSuggestionsLoading(true);
    setSuggestionsError(null);
    try {
      const data = await dashboardService.getSuggestions();
      if (seq === suggestionsSeq.current) setSuggestions(Array.isArray(data?.suggestions) ? data.suggestions : []);
    } catch (err) {
      if (seq !== suggestionsSeq.current) return;
      setSuggestionsError(err?.message || 'Could not load your recommendations.');
      setSuggestions([]);
    } finally {
      if (seq === suggestionsSeq.current) setSuggestionsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (activeSection === 'dashboard') loadDashboardData();
    else if (activeSection === 'trends') loadMoodTrends();
    else if (activeSection === 'suggestions') loadSuggestions();
  }, [activeSection, loadDashboardData, loadMoodTrends, loadSuggestions]);

  const goTo = (section) => {
    setActiveSection(section);
    setViewingBlog(null);
    setSharedArticleId(null);
    setExportStatus(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleProfileImageChange = async (event) => {
    const input = event.target;
    const file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setToast({ type: 'error', text: 'Please choose an image file (JPG or PNG).' });
      return;
    }
    if (file.size > MAX_AVATAR_SOURCE_BYTES) {
      setToast({ type: 'error', text: 'That photo is too large. Please choose one under 20 MB.' });
      return;
    }

    setAvatarUploading(true);
    try {
      let dataUrl;
      try {
        dataUrl = await resizeImageToDataUrl(file, { maxPx: MAX_AVATAR_PX });
      } catch {
        throw new Error("This image format isn't supported by your browser. Please choose a JPG or PNG.");
      }
      setAvatarPreview(dataUrl);
      await authService.updateProfileImage(dataUrl);
      updateUser({ profile_image: dataUrl });
      setToast({ type: 'success', text: 'Profile photo updated.' });
    } catch (err) {
      setToast({ type: 'error', text: err?.message || 'Could not update your profile photo.' });
    } finally {
      setAvatarPreview(null);
      setAvatarUploading(false);
    }
  };

  const handleExport = async (key) => {
    if (exportingKey) return;
    setExportingKey(key);
    setExportStatus(null);
    try {
      const result = key === 'csv' || key === 'json'
        ? await dashboardService.downloadExport(timeRange, key)
        : await dashboardService.downloadReport(key, timeRange);
      const count = isNum(result?.count) ? ` (${result.count.toLocaleString()} records)` : '';
      setExportStatus({ type: 'success', text: `Downloaded ${result?.filename || EXPORTS[key].label}${count}.` });
    } catch (err) {
      setExportStatus({ type: 'error', text: err?.message || `${EXPORTS[key].label} failed. Please try again.` });
    } finally {
      setExportingKey(null);
    }
  };

  const confirmSignOut = () => {
    setShowSignOutConfirm(false);
    logout();
  };

  const openDeleteAccount = () => {
    setDeletePassword('');
    setDeleteError('');
    setShowDeleteAccount(true);
  };

  const closeDeleteAccount = () => {
    if (!deletingAccount) setShowDeleteAccount(false);
  };

  const confirmDeleteAccount = async (event) => {
    event.preventDefault();
    if (!deletePassword) {
      setDeleteError('Enter your password to confirm.');
      return;
    }
    setDeletingAccount(true);
    setDeleteError('');
    try {
      // On success the session ends and the sign-in screen replaces this one
      await deleteAccount(deletePassword);
    } catch (err) {
      setDeleteError(err?.message || "Your account couldn't be deleted. Please try again.");
      setDeletingAccount(false);
    }
  };

  const displayName = user?.full_name || user?.name || user?.email || '';
  const avatarSrc = avatarPreview || user?.profile_image || ASSET('userprofile.png');

  const renderHeader = () => (
    <header className="app-header">
      <div className="header-left">
        <img src={ASSET('navbar-logo-final.png')} alt="Health Peek" className="navbar-logo-final" />
      </div>
      <div className="header-right">
        <div className="user-profile" title="Change your profile photo">
          <div className={`profile-image-container ${avatarUploading ? 'uploading' : ''}`}>
            <img src={avatarSrc} alt="" className="profile-image" />
            <input
              type="file"
              accept="image/*"
              onChange={handleProfileImageChange}
              className="profile-image-input"
              id="profile-image-input"
              aria-label="Change profile photo"
              disabled={avatarUploading}
            />
          </div>
          <span className="user-name">{displayName}</span>
        </div>
        <button
          type="button"
          className="theme-toggle-btn"
          onClick={toggleTheme}
          title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
          aria-label="Toggle theme"
        >
          {isDark ? (
            <svg className="theme-toggle-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
            </svg>
          ) : (
            <svg className="theme-toggle-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
            </svg>
          )}
        </button>
        <button
          type="button"
          className="sign-out-btn"
          onClick={() => setShowSignOutConfirm(true)}
          title="Sign out"
          aria-label="Sign out"
        >
          <img src={ASSET('signout.png')} alt="" className="sign-out-icon" />
        </button>
      </div>
    </header>
  );

  const renderNavigation = () => (
    <nav className="sidebar" aria-label="Main">
      <div className="nav-menu">
        {NAV_ITEMS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={activeSection === item.id ? 'nav-btn active' : 'nav-btn'}
            onClick={() => goTo(item.id)}
            aria-current={activeSection === item.id ? 'page' : undefined}
          >
            {item.icon ? (
              <img src={ASSET(item.icon)} alt="" className="nav-icon" />
            ) : (
              <span className="nav-icon nav-icon-emoji" aria-hidden="true">{item.emoji}</span>
            )}
            <span className="nav-label-full">{item.label}</span>
            <span className="nav-label-short">{item.short}</span>
          </button>
        ))}
      </div>
      <div className="sidebar-footer">
        <div className="app-description">
          <p>🌸 Supporting your journey with care and understanding</p>
        </div>
      </div>
    </nav>
  );

  const renderDashboard = () => {
    const data = dashboardData;
    const risk = String(data?.riskLevel || 'Unknown');
    const trend = TREND_LABELS[data?.trend];
    const distribution = data?.sentimentDistribution || {};
    const distTotal = ['positive', 'neutral', 'negative'].reduce((sum, k) => sum + (isNum(distribution[k]) ? distribution[k] : 0), 0);
    const emotions = Array.isArray(data?.topEmotions) ? data.topEmotions.filter((e) => e && e.emotion).slice(0, 5) : [];
    const sources = data?.sourceBreakdown && typeof data.sourceBreakdown === 'object'
      ? Object.entries(data.sourceBreakdown).filter(([, n]) => isNum(n) && n > 0)
      : [];
    const analysed = isNum(data?.communicationFrequency) ? data.communicationFrequency : isNum(data?.totalAnalyses) ? data.totalAnalyses : 0;

    return (
      <div className="dashboard">
        <div className="dashboard-header">
          <h2>Mental Health Dashboard</h2>
          <div className="time-range-selector">
            <TimeRangeSelect id="dashboard-range" value={timeRange} onChange={setTimeRange} />
          </div>
        </div>

        {dashboardError && (
          <div className="section-error">
            <ErrorAlert error={dashboardError} onClose={() => setDashboardError(null)} />
            <button type="button" className="retry-btn" onClick={loadDashboardData}>Try again</button>
          </div>
        )}

        {dashboardLoading && !data ? (
          <DashboardSkeleton />
        ) : data && (data.isEmpty || analysed === 0) ? (
          <div className="empty-state">
            <h3>No data for this period yet</h3>
            <p>Analyze a message, record your voice or import a chat to see your insights here.</p>
            <button type="button" className="start-analysis-btn" onClick={() => goTo('analyze')}>
              Start analysis
            </button>
          </div>
        ) : data ? (
          <>
            <div className={`dashboard-cards ${dashboardLoading ? 'is-refreshing' : ''}`}>
              <div className="card">
                <h3>Overall Wellbeing</h3>
                <div className="score-circle positive">{isNum(data.wellbeingScore) ? data.wellbeingScore.toFixed(1).replace(/\.0$/, '') : '–'}/10</div>
                {data.description && <p>{data.description}</p>}
                {trend && (
                  <p className={`trend-badge ${data.trend}`}>
                    {trend.icon} {trend.text}
                  </p>
                )}
              </div>

              <div className="card">
                <h3>Risk Level</h3>
                <div className={`risk-indicator ${risk.toLowerCase()}`}>{risk}</div>
                <p>Based on the messages analysed in this period.</p>
              </div>

              <div className="card">
                <h3>Activity</h3>
                <div className="activity-count">
                  {analysed.toLocaleString()}
                  <span>{analysed === 1 ? 'message analysed' : 'messages analysed'}</span>
                </div>
                <p className="activity-sub">
                  {isNum(data.messagesPerDay) && <>{data.messagesPerDay > 0 && data.messagesPerDay < 0.1 ? '<0.1' : data.messagesPerDay.toLocaleString(undefined, { maximumFractionDigits: 1 })} per day</>}
                  {isNum(data.messagesPerDay) && isNum(data.activeDays) && ' · '}
                  {isNum(data.activeDays) && <>{data.activeDays} active {data.activeDays === 1 ? 'day' : 'days'}</>}
                </p>
                {sources.length > 0 && (
                  <div className="dash-chips">
                    {sources.map(([key, n]) => (
                      <span key={key} className="dash-chip">
                        {SOURCE_LABELS[key] || capitalize(key)}: {n.toLocaleString()}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {distTotal > 0 && (
                <div className="card">
                  <h3>Mood Mix</h3>
                  <div className="mood-mix-bar" aria-hidden="true">
                    {['positive', 'neutral', 'negative'].map((k) =>
                      isNum(distribution[k]) && distribution[k] > 0 ? (
                        <span key={k} className={`mood-mix-seg ${k}`} style={{ width: `${(distribution[k] / distTotal) * 100}%` }} />
                      ) : null
                    )}
                  </div>
                  <ul className="mood-mix-legend">
                    {['positive', 'neutral', 'negative'].map((k) => (
                      <li key={k}>
                        <span className={`legend-dot ${k}`} aria-hidden="true" />
                        {capitalize(k)}: {Math.round(((isNum(distribution[k]) ? distribution[k] : 0) / distTotal) * 100)}%
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {emotions.length > 0 && (
                <div className="card">
                  <h3>Top Emotions</h3>
                  <div className="emotion-rows">
                    {emotions.map((e) => {
                      const share = isNum(e.share) ? Math.max(0, Math.min(1, e.share)) : 0;
                      return (
                        <div key={e.emotion} className="emotion-row">
                          <span className="emotion-row-name">{capitalize(e.emotion)}</span>
                          <div className="emotion-row-bar">
                            <div className="emotion-row-fill" style={{ width: `${share * 100}%` }} />
                          </div>
                          <span className="emotion-row-value">{Math.round(share * 100)}%</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {risk === 'High' && (
              <SupportResources
                level="high"
                message="Your recent messages suggest you've been going through a lot. You don't have to handle it alone — these free, confidential services can help, and the Companion Chat is here any time."
              />
            )}
          </>
        ) : null}
      </div>
    );
  };

  const renderMoodTrends = () => {
    const points = moodData
      .map((p) => ({ ...p, day: parseLocalDay(p?.date) }))
      .filter((p) => p.day)
      .sort((a, b) => a.day - b.day);
    const labelEvery = Math.max(1, Math.ceil(points.length / 15));
    const moods = points.map(pointMood);
    const share = (mood) => (points.length ? Math.round((moods.filter((m) => m === mood).length / points.length) * 100) : 0);
    const totalMessages = points.reduce((sum, p) => sum + (isNum(p.count) ? p.count : 0), 0);

    return (
      <div className="mood-trends">
        <div className="trends-header">
          <h2>Mood Trends Analysis</h2>
          <div className="time-range-selector">
            <TimeRangeSelect id="trends-range" value={timeRange} onChange={setTimeRange} />
          </div>
        </div>

        {trendsError && (
          <div className="section-error">
            <ErrorAlert error={trendsError} onClose={() => setTrendsError(null)} />
            <button type="button" className="retry-btn" onClick={loadMoodTrends}>Try again</button>
          </div>
        )}

        {trendsLoading && points.length === 0 ? (
          <MoodTrendsSkeleton />
        ) : points.length > 0 ? (
          <>
            <div className="chart-container" ref={scrollChartToLatest}>
              <div className="chart" style={{ minWidth: `${points.length * 14}px` }}>
                {points.map((p, index) => {
                  const score = pointScore(p);
                  const mood = moods[index];
                  const dayLabel = p.day.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
                  const count = isNum(p.count) ? p.count : null;
                  return (
                    <div key={p.date} className="chart-bar">
                      <div
                        className={`bar ${mood}`}
                        style={{ height: `${Math.round(Math.abs(score) * 140) + 16}px` }}
                        title={`${dayLabel}: ${mood}${count !== null ? ` · ${count} ${count === 1 ? 'message' : 'messages'}` : ''} · score ${score > 0 ? '+' : ''}${score.toFixed(2)}`}
                      ></div>
                      <span className="chart-date">{index % labelEvery === 0 ? p.day.getDate() : ' '}</span>
                    </div>
                  );
                })}
              </div>
              <p className="chart-caption">
                Each bar is one day — taller bars mean stronger feelings. {points[0].day.toLocaleDateString()} to{' '}
                {points[points.length - 1].day.toLocaleDateString()}.
              </p>
            </div>
            <div className="trend-summary">
              <div className="trend-card">
                <h4>Positive days</h4>
                <span className="trend-number">{share('positive')}%</span>
              </div>
              <div className="trend-card">
                <h4>Neutral days</h4>
                <span className="trend-number">{share('neutral')}%</span>
              </div>
              <div className="trend-card">
                <h4>Negative days</h4>
                <span className="trend-number">{share('negative')}%</span>
              </div>
              <div className="trend-card">
                <h4>Days tracked</h4>
                <span className="trend-number">{points.length}</span>
              </div>
              {totalMessages > 0 && (
                <div className="trend-card">
                  <h4>Messages</h4>
                  <span className="trend-number">{totalMessages.toLocaleString()}</span>
                </div>
              )}
            </div>
          </>
        ) : !trendsError ? (
          <div className="empty-state">
            <h3>No mood data for this period</h3>
            <p>Analyze some messages to start tracking your mood over time.</p>
            <button type="button" className="start-analysis-btn" onClick={() => goTo('analyze')}>
              Start analysis
            </button>
          </div>
        ) : null}
      </div>
    );
  };

  const renderSuggestions = () => {
    if (viewingBlog) {
      return <BlogView blogId={viewingBlog} onClose={() => setViewingBlog(null)} />;
    }

    return (
      <div className="suggestions">
        <h2>Personalized Recommendations</h2>
        {suggestionsError && (
          <div className="section-error">
            <ErrorAlert error={suggestionsError} onClose={() => setSuggestionsError(null)} />
            <button type="button" className="retry-btn" onClick={loadSuggestions}>Try again</button>
          </div>
        )}
        {suggestionsLoading && suggestions.length === 0 ? (
          <SuggestionsSkeleton />
        ) : suggestions.length === 0 ? (
          !suggestionsError && (
            <div className="empty-state">
              <h3>No recommendations right now</h3>
              <p>Analyze a few messages or import a chat, and we&apos;ll suggest ideas that fit how you&apos;ve been feeling.</p>
              <button type="button" className="start-analysis-btn" onClick={() => goTo('analyze')}>
                Start analysis
              </button>
            </div>
          )
        ) : (
          <div className="suggestions-grid">
            {suggestions.map((suggestion, index) => (
              <SuggestionCard
                key={suggestion.id || `${suggestion.title}-${index}`}
                suggestion={suggestion}
                onLearnMore={(blogId) => setViewingBlog(blogId)}
              />
            ))}
          </div>
        )}
      </div>
    );
  };

  const exportButton = (key, className, label, extraClass = '') => (
    <button
      type="button"
      className={`export-btn ${className} ${extraClass}`}
      onClick={() => handleExport(key)}
      disabled={!!exportingKey}
      aria-busy={exportingKey === key}
    >
      {exportingKey === key ? '⏳ Preparing…' : label}
    </button>
  );

  const renderExport = () => (
    <div className="export-section">
      <h2>Export & Reports</h2>
      <div className="time-range-selector export-range">
        <label htmlFor="export-range">Time period:</label>
        <TimeRangeSelect id="export-range" value={timeRange} onChange={setTimeRange} disabled={!!exportingKey} />
      </div>

      {exportStatus && (
        <ErrorAlert
          type={exportStatus.type === 'success' ? 'success' : 'error'}
          error={exportStatus.text}
          onClose={() => setExportStatus(null)}
        />
      )}

      <div className="export-options">
        <div className="export-card">
          <div className="export-icon">📄</div>
          <h4>Personal Report</h4>
          <p>Your mood trends, emotional patterns and personalised recommendations, for self-reflection.</p>
          {exportButton('personal', 'personal', '📥 Download PDF report')}
        </div>

        <div className="export-card">
          <div className="export-icon">🏥</div>
          <h4>Clinical Summary</h4>
          <p>A structured summary with statistics and risk indicators you can share with a healthcare professional.</p>
          {exportButton('clinical', 'clinical', '📥 Download clinical summary')}
        </div>

        <div className="export-card">
          <div className="export-icon">📊</div>
          <h4>Data Charts</h4>
          <p>Charts and statistical summaries of your analyses in a printable PDF.</p>
          {exportButton('charts', 'data', '📥 Download charts PDF')}
        </div>

        <div className="export-card">
          <div className="export-icon">💾</div>
          <h4>Raw Data Export</h4>
          <p>All your analyses for this period as CSV (opens in Excel) or JSON.</p>
          <div className="export-raw-buttons">
            {exportButton('csv', 'data', '📥 CSV', 'export-btn-half')}
            {exportButton('json', 'data', '📥 JSON', 'export-btn-half')}
          </div>
        </div>
      </div>

      <div className="export-note">
        <p>
          <strong>📌 Note:</strong> Reports cover the analyses saved in the selected period. They are a self-help aid,
          not a medical diagnosis. Generating a PDF can take up to a minute while the free server wakes up.
        </p>
      </div>

      <div className="account-danger-zone">
        <div>
          <h3>Delete account</h3>
          <p>
            Permanently deletes your account with every analysis, imported chat and article like. This can't be
            undone, so download anything you want to keep first.
          </p>
        </div>
        <button type="button" className="danger-btn" onClick={openDeleteAccount}>
          Delete account
        </button>
      </div>
    </div>
  );

  const renderContent = () => {
    switch (activeSection) {
      case 'dashboard':
        return renderDashboard();
      case 'analyze':
        return <ChatForm />;
      case 'trends':
        return renderMoodTrends();
      case 'suggestions':
        return renderSuggestions();
      case 'blogs':
        return <BlogPage initialArticleId={sharedArticleId} />;
      case 'companion':
        return <CompanionChat />;
      case 'export':
        return renderExport();
      default:
        return <ChatForm />;
    }
  };

  return (
    <div className="App">
      {renderHeader()}
      <div className="app-layout">
        {renderNavigation()}
        <main className="main-content">
          {toast && (
            <ErrorAlert
              type={toast.type === 'success' ? 'success' : 'error'}
              error={toast.text}
              onClose={() => setToast(null)}
            />
          )}
          {renderContent()}
        </main>
      </div>

      {showSignOutConfirm && (
        <div className="popup-overlay" onClick={() => setShowSignOutConfirm(false)}>
          <div className="popup-modal" role="dialog" aria-modal="true" aria-labelledby="signout-title" onClick={(e) => e.stopPropagation()}>
            <div className="popup-header">
              <h3 id="signout-title">Sign out?</h3>
            </div>
            <div className="popup-content">
              <p>Are you sure you want to sign out?</p>
            </div>
            <div className="popup-actions">
              <button type="button" className="popup-btn confirm-btn" onClick={confirmSignOut}>
                Sign out
              </button>
              <button type="button" className="popup-btn cancel-btn" onClick={() => setShowSignOutConfirm(false)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {showDeleteAccount && (
        <div className="popup-overlay" onClick={closeDeleteAccount}>
          <form
            className="popup-modal delete-account-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-account-title"
            aria-describedby="delete-account-desc"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => { if (e.key === 'Escape') closeDeleteAccount(); }}
            onSubmit={confirmDeleteAccount}
            noValidate
          >
            <div className="popup-header">
              <h3 id="delete-account-title">Delete your account?</h3>
            </div>
            <div className="popup-content">
              <p id="delete-account-desc">
                Your account, every analysis, your imported chats and your article likes will be deleted for good.
              </p>
              <label htmlFor="delete-account-password">Enter your password to confirm</label>
              <input
                id="delete-account-password"
                type="password"
                autoComplete="current-password"
                maxLength={128}
                value={deletePassword}
                onChange={(e) => {
                  setDeletePassword(e.target.value);
                  setDeleteError('');
                }}
                disabled={deletingAccount}
                autoFocus
              />
              {deleteError && <p className="delete-account-error" role="alert">{deleteError}</p>}
            </div>
            <div className="popup-actions">
              <button type="submit" className="popup-btn confirm-btn danger" disabled={deletingAccount}>
                {deletingAccount ? 'Deleting…' : 'Delete my account'}
              </button>
              <button type="button" className="popup-btn cancel-btn" onClick={closeDeleteAccount} disabled={deletingAccount}>
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

function App() {
  const { isAuthenticated, loading } = useAuth();

  if (loading) {
    return (
      <div className="App">
        <div className="loading">
          <div className="spinner"></div>
          <span>Loading...</span>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <div className="App">
        <div className="login-split-container">
          <div className="login-left-panel">
            <div className="login-branding">
              <img src={ASSET('logo.png')} alt="Health Peek" className="login-logo" />
              <h1 className="login-title">Health Peek</h1>
              <p className="login-subtitle">Supporting your journey with care and understanding</p>
              <div className="login-features">
                <div className="feature-item">
                  <span>Mental Health Analysis</span>
                </div>
                <div className="feature-item">
                  <span>Secure & Private</span>
                </div>
                <div className="feature-item">
                  <span>See Insights</span>
                </div>
              </div>
            </div>
          </div>
          <div className="login-right-panel">
            <div className="auth-form-container">
              <div className="auth-header">
                <h2>Welcome</h2>
                <p>Sign in or create a free account to continue your mental health journey</p>
              </div>
              <AuthForm />
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <AnalysisProvider>
      <AppContent />
    </AnalysisProvider>
  );
}

export default App;
