import React from 'react';
import { render, screen } from '@testing-library/react';
import AnalysisResultCard from '../analysis/AnalysisResultCard';

const base = {
  sentiment: 'negative',
  confidence: 0.82,
  emotions: { sadness: 0.6, fear: 0.2, neutral: 0.1 },
  scores: { positive: 0.05, negative: 0.6, neutral: 0.35, compound: -0.64 },
  language: 'hinglish',
};

describe('AnalysisResultCard', () => {
  it('shows mood, emotions and language without a support card for low risk', () => {
    render(<AnalysisResultCard result={{ ...base, risk: { level: 'low', crisis: false, indicators: [], message: null } }} />);
    expect(screen.getByText('😔 Negative')).toBeInTheDocument();
    expect(screen.getByText('82% confident')).toBeInTheDocument();
    expect(screen.getByText('Sadness')).toBeInTheDocument();
    expect(screen.getByText('Hinglish')).toBeInTheDocument();
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });

  it('lists the server support resources with tap-to-call links for high risk', () => {
    render(
      <AnalysisResultCard
        result={{
          ...base,
          risk: { level: 'high', crisis: true, indicators: ['self-harm'], message: 'Please reach out to someone now.' },
          support_resources: [{ name: 'Tele-MANAS', contact: '14416', description: '24x7', region: 'India', url: null }],
        }}
      />
    );
    expect(screen.getByRole('note')).toBeInTheDocument();
    expect(screen.getByText('Please reach out to someone now.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /14416/ })).toHaveAttribute('href', 'tel:14416');
    expect(screen.queryByText(/notified/i)).not.toBeInTheDocument();
  });
});
