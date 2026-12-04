import { DBProvider } from './dbProvider.js';
import { createPersistenceCommand, PersistenceCommandType } from './persistenceCommand.js';
function _toPatch(record){
  const patch={};
  for(const [k,v] of Object.entries(record||{})){
    if(k==='id') continue;
    if(v===undefined) continue;
    patch[k]=v;
  }
  return patch;
}
export const ReceiptRepository = {
  async getById(id, {tx}={}){ return tx? tx.getById('receipts',id): DBProvider.get('receipts',id); },
  async getAll({tx}={}={}){ return tx? tx.getAll('receipts'): DBProvider.getAll('receipts'); },
  async update(id, patch){ return DBProvider.update('receipts',id,patch); },
  prepareReceiptOperation(receipt, meta={}, type=PersistenceCommandType.ADD){
    if(type===PersistenceCommandType.UPDATE) return createPersistenceCommand(type,'Receipt',receipt.id,{patch:_toPatch(receipt), meta});
    if(type===PersistenceCommandType.DELETE) return createPersistenceCommand(type,'Receipt',receipt.id,{meta});
    return createPersistenceCommand(PersistenceCommandType.ADD,'Receipt',receipt.id,{payload:receipt, meta});
  },
  prepareReceiptRowOperations(rows, meta={}, type=PersistenceCommandType.ADD){
    return rows.map(row=>{
      if(type===PersistenceCommandType.UPDATE) return createPersistenceCommand(type,'ReceiptRow',row.row_id,{patch:_toPatch(row), meta});
      if(type===PersistenceCommandType.DELETE) return createPersistenceCommand(type,'ReceiptRow',row.row_id,{meta});
      return createPersistenceCommand(PersistenceCommandType.ADD,'ReceiptRow',row.row_id,{payload:row, meta});
    });
  },
  async getRowById(rowId, {tx}={}){ return tx? tx.getById('receipt_rows',rowId): DBProvider.get('receipt_rows',rowId); },
  async getRowsByReceipt(receiptId, {tx}={}){ if(tx) return tx.findByFields('receipt_rows',{receipt_id: receiptId}); return DBProvider.findByFields('receipt_rows',{receipt_id: receiptId}); },
};
