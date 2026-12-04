import { apiGetTreasury, apiCreateTreasury, apiDeleteTreasury } from './apiClient.js';
export const DashboardRepository = {
  async getCapitalTransactions(){ return apiGetTreasury(); },
  async saveTransaction(payload){ return apiCreateTreasury(payload); },
  async deleteTransaction(id){ return apiDeleteTreasury(id); },
};
