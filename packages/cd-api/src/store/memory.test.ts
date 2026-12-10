import { describeStoreContract } from './contract.js';
import { MemoryStore } from './memory.js';

describeStoreContract('MemoryStore', () => new MemoryStore());
