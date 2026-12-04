/**
 * authRepository.js — SQLite auth via server session endpoints
 */
export const AuthRepository = {
  async getAdminCredentials(){
    try{
      const res=await fetch('/api/auth/status', {credentials:'include'});
      const j=await res.json().catch(()=>null);
      if(j && j.authenticated) return {id:'admin', password_hash:'***'};
      return null;
    }catch{ return null; }
  },
  async saveAdminCredentials(payload){
    throw new Error('Direct admin save removed — use /api/auth/setup');
  },
};
