import React, { createContext, useContext, useState, useCallback } from 'react';
import { analysisService } from '../services';

const AnalysisContext = createContext();

export const useAnalysis = () => {
  const context = useContext(AnalysisContext);
  if (!context) {
    throw new Error('useAnalysis must be used within an AnalysisProvider');
  }
  return context;
};

const MAX_LOCAL_ITEMS = 100;

export const AnalysisProvider = ({ children }) => {
  const [analysisHistory, setAnalysisHistory] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState(null);

  // Load analysis history (single + voice analyses) from the backend
  const loadAnalysisHistory = useCallback(async (limit = 50) => {
    setIsLoading(true);
    setError(null);
    try {
      const response = await analysisService.getAnalysisHistory(limit);
      const history = Array.isArray(response?.analyses) ? response.analyses : Array.isArray(response) ? response : [];
      setAnalysisHistory(history);
      return history;
    } catch (err) {
      setError(err?.message || 'Could not load your analysis history.');
      return [];
    } finally {
      setIsLoading(false);
    }
  }, []);

  // The analysis is already saved by the backend; this only updates the list immediately
  const addAnalysis = useCallback((message, analysisResult, extra = {}) => {
    if (!analysisResult) return null;
    const now = new Date().toISOString();
    const newEntry = {
      id: analysisResult.analysis_id,
      analysis_id: analysisResult.analysis_id,
      message,
      sentiment: analysisResult.sentiment,
      confidence: analysisResult.confidence,
      emotions: analysisResult.emotions,
      emoji_analysis: analysisResult.emoji_analysis,
      scores: analysisResult.scores,
      risk: analysisResult.risk,
      language: analysisResult.language,
      source: extra.source || analysisResult.source,
      timestamp: analysisResult.timestamp || now,
      created_at: analysisResult.timestamp || now,
    };

    setAnalysisHistory((prev) => {
      const list = Array.isArray(prev) ? prev : [];
      if (newEntry.analysis_id && list.some((item) => item.analysis_id === newEntry.analysis_id)) {
        return list;
      }
      return [newEntry, ...list].slice(0, MAX_LOCAL_ITEMS);
    });
    return newEntry;
  }, []);

  const removeAnalysis = useCallback(async (analysisId) => {
    await analysisService.deleteAnalysis(analysisId);
    setAnalysisHistory((prev) =>
      prev.filter((item) => item.analysis_id !== analysisId && item.id !== analysisId)
    );
  }, []);

  const clearHistory = useCallback(() => {
    setAnalysisHistory([]);
    setError(null);
  }, []);

  const refreshHistory = useCallback(() => loadAnalysisHistory(), [loadAnalysisHistory]);

  const value = {
    analysisHistory,
    isLoading,
    error,
    loadAnalysisHistory,
    addAnalysis,
    removeAnalysis,
    clearHistory,
    refreshHistory,
    setError,
  };

  return (
    <AnalysisContext.Provider value={value}>
      {children}
    </AnalysisContext.Provider>
  );
};
