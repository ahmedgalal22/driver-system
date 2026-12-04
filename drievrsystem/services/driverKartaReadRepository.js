import { apiGetDriverKartas } from './apiClient.js';
export const DriverKartaReadRepository = {
  async getDriverKartasViaApi(driverId){ return apiGetDriverKartas(driverId); },
  async getDriverKartasData(driverId){
    // Always SQLite via HTTP
    const kartas=await apiGetDriverKartas(driverId);
    return kartas.map(k=> ({row: k, receipt: {id: k.receipt_id, receipt_date: k.receipt_date}}));
  }
};
