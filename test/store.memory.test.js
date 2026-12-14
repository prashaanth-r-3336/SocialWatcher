'use strict';

const { createMemoryStore } = require('../store/memory');
const storeContract = require('../test-support/store-contract');

storeContract('memory store', (now) => createMemoryStore(now ? { now } : {}));
