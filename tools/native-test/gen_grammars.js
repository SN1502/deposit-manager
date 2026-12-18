const DM = require(__dirname + '/dm_node.js')(process.argv[2]);
const fs = require('fs');
const data = DM.model.normalizeData({
  members: [{ id: 'M1', name: 'Amma', village: 'Tambaram' }, { id: 'M2', name: 'Appa', village: 'Vellore' }, { id: 'M3', name: 'லட்சுமி "Lakshmi"', village: '' }],
  deposits: [{ id: '1', memberId: 'M1', bank: 'SBI', depositAmount: 100000, interestRate: 7.1, startDate: '2026-01-05', days: 365 }]
});
const out = process.argv[3];
fs.writeFileSync(out + '/query.gbnf', DM.ai.queryGrammar(data));
fs.writeFileSync(out + '/extract.gbnf', DM.ai.extractGrammar(data));
fs.writeFileSync(out + '/query-prompt.txt', DM.ai.queryPrompt(data, '2026-12-18'));
