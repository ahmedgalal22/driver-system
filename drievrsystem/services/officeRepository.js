import { apiGetOffices, apiCreateOffices, apiUpdateOffice, apiDeleteOffice, apiAddHamolaRow, apiUpdateHamolaRow, apiDeleteHamolaRow } from './apiClient.js';

function _normalizeHamolaRows(raw, officeIdForError) {
  if (raw == null || raw === '') return [];
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    const t = raw.trim();
    if (t === '' || t === 'null') return [];
    try {
      const parsed = JSON.parse(t);
      if (!Array.isArray(parsed)) throw new Error('hamolaRows JSON is not an array');
      return parsed;
    } catch (e) {
      const ctx = officeIdForError ? ` office ${officeIdForError}` : '';
      throw new Error(`hamolaRows malformed JSON${ctx}: ${e.message}`);
    }
  }
  // Unexpected type (object etc) — treat as error, do not silently return empty
  throw new Error(`hamolaRows unexpected type ${typeof raw}${officeIdForError ? ' for office '+officeIdForError : ''}`);
}

function _normalizeOffice(office) {
  if (!office || typeof office !== 'object') return office;
  const out = { ...office };
  try {
    out.hamolaRows = _normalizeHamolaRows(office.hamolaRows, office.id);
  } catch (e) {
    // Re-throw with office context — caller must surface, not swallow
    throw e;
  }
  return out;
}

function _normalizeOffices(list) {
  if (!Array.isArray(list)) return list;
  return list.map(_normalizeOffice);
}

export const OfficeRepository = {
  async getById(id){
    const all = await apiGetOffices();
    const normalized = _normalizeOffices(all);
    return normalized.find(o => String(o.id) === String(id)) || null;
  },
  async getAll(){
    const all = await apiGetOffices();
    return _normalizeOffices(all);
  },
  async findByName(name){
    const all = await apiGetOffices();
    const normalized = _normalizeOffices(all);
    return normalized.filter(o => String(o.name) === String(name));
  },
  async update(id, patch){
    const updated = await apiUpdateOffice(id, patch);
    return _normalizeOffice(updated);
  },
  async delete(id){
    return apiDeleteOffice(id);
  },
  async transaction(ops){
    // legacy bulk-create path: ops = [{op:'add', store:'offices', payload:{name,phone}}]
    const rows = (Array.isArray(ops) ? ops : []).map(o => o.payload || o.patch).filter(Boolean);
    if(rows.length) {
      const created = await apiCreateOffices(rows);
      // apiCreateOffices may return single object or array; normalize if array
      if (Array.isArray(created)) return _normalizeOffices(created);
      if (created && typeof created === 'object') return _normalizeOffice(created);
      return created;
    }
    return [];
  },
  // Hamola dedicated endpoints
  async addHamolaRow(officeId, row){
    const updated = await apiAddHamolaRow(officeId, row);
    return _normalizeOffice(updated);
  },
  async updateHamolaRow(officeId, rowId, patch){
    const updated = await apiUpdateHamolaRow(officeId, rowId, patch);
    return _normalizeOffice(updated);
  },
  async deleteHamolaRow(officeId, rowId){
    const updated = await apiDeleteHamolaRow(officeId, rowId);
    return _normalizeOffice(updated);
  },
};
