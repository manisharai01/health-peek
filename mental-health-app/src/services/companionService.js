import api from './api';
import { CONFIG } from '../config';

class CompanionService {
  /**
   * Send a message to the AI companion.
   * @param {string} message
   * @param {Array<{role: string, content: string}>} history
   * @returns {Promise<{reply: string, crisis: boolean, resources: Array}>}
   */
  async chat(message, history = []) {
    const data = await api.post('/api/companion/chat', {
      message: message.slice(0, CONFIG.MAX_COMPANION_MESSAGE_LENGTH),
      conversation_history: history
        .filter(t => (t.role === 'user' || t.role === 'assistant') && t.content)
        .slice(-12)
        .map(t => ({ role: t.role, content: String(t.content).slice(0, CONFIG.MAX_COMPANION_MESSAGE_LENGTH) })),
    }, { timeout: 45000 });
    return {
      reply: data?.reply || '',
      crisis: !!data?.crisis,
      resources: Array.isArray(data?.resources) ? data.resources : [],
    };
  }
}

export default new CompanionService();
