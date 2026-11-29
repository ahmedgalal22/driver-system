import { DBProvider } from './dbProvider.js';

const ADMIN_ID = 'admin';

export const AuthRepository = {
  async getAdminCredentials() {
    return DBProvider.get('adminCredentials', ADMIN_ID);
  },
  async saveAdminCredentials(payload) {
    const record = payload && payload.id ? payload : { ...payload, id: ADMIN_ID };
    if (!record.password_hash) throw new Error('[AuthRepository] password_hash is required');
    // Use put semantics: if exists, update; else add.
    const existing = await DBProvider.get('adminCredentials', ADMIN_ID);
    if (existing) {
      return DBProvider.update('adminCredentials', ADMIN_ID, { password_hash: record.password_hash });
    }
    return DBProvider.save('adminCredentials', record);
  }
};
