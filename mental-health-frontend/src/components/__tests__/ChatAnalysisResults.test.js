import React from 'react';
import { render, screen } from '@testing-library/react';
import ChatAnalysisResults from '../analysis/ChatAnalysisResults';

describe('ChatAnalysisResults', () => {
  it('renders an analysis with most fields missing without crashing', () => {
    render(<ChatAnalysisResults analysis={{ red_flags: { overall_health: 'moderate' } }} />);
    expect(screen.getByText('Overall: Moderate')).toBeInTheDocument();
  });

  it('shows the summary, already-formatted hours and the support card for crisis messages', () => {
    const analysis = {
      format_detected: 'whatsapp',
      total_messages_analyzed: 120,
      participants: { Asha: { name: 'Asha', role: 'you', message_count: 70 }, Ravi: { name: 'Ravi', role: 'other', message_count: 50 } },
      messaging_patterns: { most_active_hours: [{ hour: '09:00', count: 12 }, { hour: 22, count: 8 }] },
      sentiment_analysis: {
        Asha: { positive_ratio: 0.2, neutral_ratio: 0.3, negative_ratio: 0.5, overall: 'negative', average_score: -0.42, top_emotions: [{ emotion: 'sadness', share: 0.4 }], crisis_messages: 1 },
      },
      red_flags: { red_flags: [], warnings: [], total_red_flags: 0, total_warnings: 0, overall_health: 'unhealthy' },
      summary: { health_score: 38, overall_health: 'unhealthy', your_name: 'Asha', saved_to_dashboard: 70, crisis_messages: 1, insights: ['You send most messages late at night.'], has_timestamps: true },
    };
    render(<ChatAnalysisResults analysis={analysis} />);

    expect(screen.getByText('38')).toBeInTheDocument();
    expect(screen.getByText(/70 of your messages were added to your dashboard/)).toBeInTheDocument();
    expect(screen.getByText('You send most messages late at night.')).toBeInTheDocument();
    expect(screen.getByText(/09:00 \(12 msgs\)/)).toBeInTheDocument();
    expect(screen.getByText(/22:00 \(8 msgs\)/)).toBeInTheDocument();
    expect(screen.queryByText(/09:00:00/)).not.toBeInTheDocument();
    expect(screen.getByText(/Sadness 40%/)).toBeInTheDocument();
    expect(screen.getByText("You don't have to go through this alone")).toBeInTheDocument();
    expect(screen.getAllByText('Overall: Unhealthy').length).toBeGreaterThan(0);
  });
});
