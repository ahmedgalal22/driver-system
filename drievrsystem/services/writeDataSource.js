import { DBProvider } from './dbProvider.js';
import { PersistenceCommandType } from './persistenceCommand.js';
const AGGREGATE_STORES = Object.freeze({ Receipt:'receipts', ReceiptRow:'receipt_rows', Ledger:'vehicle_ledger', LoadPrice:'loadPrices' });
function _resolveStore(aggregate){ const s=AGGREGATE_STORES[aggregate]; if(!s) throw new Error(`Unknown aggregate "${aggregate}"`); return s; }
function _toDbOp(cmd){
  const store=_resolveStore(cmd?.aggregate);
  switch(cmd?.type){
    case PersistenceCommandType.ADD: return {op:'add', store, payload: cmd.payload};
    case PersistenceCommandType.UPDATE: return {op:'update', store, id: cmd.id, patch: cmd.patch};
    case PersistenceCommandType.DELETE: return {op:'delete', store, id: cmd.id};
    default: throw new Error(`Unknown command type: ${cmd?.type}`);
  }
}
export const WriteDataSource = {
  async execute(commands, meta){
    if(!Array.isArray(commands)||commands.length===0) return [];
    return DBProvider.transaction(commands.map(_toDbOp), meta);
  },
  async executeWithinTransaction(tx, commands){
    if(!tx|| typeof tx.runOps!=='function') throw new Error('transaction context with runOps is required.');
    if(!Array.isArray(commands)||commands.length===0) return [];
    return tx.runOps(commands.map(_toDbOp));
  },
};
