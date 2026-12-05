import { ApiService } from './base';

export const COMPANION_MAX_CHARS = 2000;
const HISTORY_TURNS = 12;

export class CompanionService extends ApiService {
  /**
   * Send a message to the AI companion.
   * @param {string} message - The user's message (max 2000 chars).
   * @param {Array<{role: string, content: string}>} history - Prior conversation turns.
   * @returns {Promise<{reply: string, crisis: boolean, resources: Array}>}
   */
  async chat(message, history = []) {
    const conversationHistory = history
      .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
      .slice(-HISTORY_TURNS)
      .map((m) => ({ role: m.role, content: m.content.slice(0, COMPANION_MAX_CHARS) }));

    const data = await this.request('/api/companion/chat', {
      method: 'POST',
      body: JSON.stringify({
        message: message.slice(0, COMPANION_MAX_CHARS),
        conversation_history: conversationHistory,
      }),
      timeout: 90 * 1000,
    });
    return {
      reply: (data && data.reply) || "I'm here with you. Could you tell me a little more?",
      crisis: !!(data && data.crisis),
      resources: Array.isArray(data?.resources) ? data.resources : [],
    };
  }
}

export const companionService = new CompanionService();
