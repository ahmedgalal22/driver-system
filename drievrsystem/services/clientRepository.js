import { apiGetOwners, apiCreateOwner, apiUpdateOwner, apiDeleteOwner, apiGetVehicles, apiCreateVehicle, apiUpdateVehicle, apiDeleteVehicle, apiGetDrivers, apiCreateDriver, apiCreateDriverUnique, apiUpdateDriver, apiDeleteDriver } from './apiClient.js';
export const ClientRepository = {
  async getOwnerById(id){ const all=await apiGetOwners(); return all.find(o=> String(o.id)===String(id))||null; },
  async getAllOwners(){ return apiGetOwners(); },
  async findOwnersByNumber(vehicleNumber){
    const n=String(vehicleNumber??'').trim().replace(/\s+/g,' ').toLowerCase();
    if(!n) return [];
    const all=await apiGetOwners();
    return all.filter(o=> String(o.vehicle_number||o.name||'').trim().replace(/\s+/g,' ').toLowerCase()===n);
  },
  async saveOwner(payload){ return apiCreateOwner(payload); },
  async updateOwner(id,patch){ return apiUpdateOwner(id,patch); },
  async deleteOwner(id){ return apiDeleteOwner(id); },
  async getVehicleById(id){ const all=await apiGetVehicles(); return all.find(v=> String(v.id)===String(id))||null; },
  async getAllVehicles(){ return apiGetVehicles(); },
  async getVehiclesByPlate(plate){ const all=await apiGetVehicles({plate}); return all; },
  async saveVehicle(payload){ return apiCreateVehicle(payload); },
  async updateVehicle(id,patch){ return apiUpdateVehicle(id,patch); },
  async deleteVehicle(id){ return apiDeleteVehicle(id); },
  async getDriverById(id){ const all=await apiGetDrivers(); return all.find(d=> String(d.id)===String(id))||null; },
  async getDrivers(){ return apiGetDrivers(); },
  async saveDriver(payload){ return apiCreateDriver(payload); },
  async createDriverUnique(name){ return apiCreateDriverUnique(name); },
  async updateDriver(id,patch){ return apiUpdateDriver(id,patch); },
  async deleteDriver(id){ return apiDeleteDriver(id); },
};
