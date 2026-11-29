import { DBProvider } from './dbProvider.js';

const ADMIN_ID = 'admin';

export const AuthRepository = {
  async getAdminCredentials() {
    return DBProvider.get('adminCredentials', ADMIN_ID);
  },
  async saveAdminCredentials(payload) {
    if (payload && 'id' in payload && payload.id !== ADMIN_ID) {
      throw new Error('[AuthRepository] only admin credential id is allowed');
    }
    const record = { ...payload, id: ADMIN_ID };
    if (!record.password_hash) throw new Error('[AuthRepository] password_hash is required');
    // Use put semantics: if exists, update; else add.
    const existing = await DBProvider.get('adminCredentials', ADMIN_ID);
    if (existing) {
      return DBProvider.update('adminCredentials', ADMIN_ID, { password_hash: record.password_hash });
    }
    return DBProvider.save('adminCredentials', record);
  }
};
