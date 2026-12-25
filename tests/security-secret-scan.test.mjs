import test from 'node:test';import assert from 'node:assert/strict';import {secretKinds} from '../scripts/security-secret-scan.mjs';
test('recognizes high-confidence synthetic signatures without outputting material',()=>{
 const key=['-----BEGIN PRIVATE KEY-----','A'.repeat(32)].join('\n');
 assert.deepEqual(secretKinds(key),['private-key']);
 assert.deepEqual(secretKinds('gh'+'p_'+'A'.repeat(36)),['github-token']);
 assert.deepEqual(secretKinds('s'+'k-proj-'+'A'.repeat(48)),['openai-key']);
 assert.deepEqual(secretKinds('AK'+'IA'+'A'.repeat(16)),['aws-access-id']);
 assert.deepEqual(secretKinds('OPENAI_API_KEY=\nDATABASE_URL=postgresql://USER:PASSWORD@HOST/DB'),[]);
});
test('recognizes the providers RTICORE actually uses and ignores documentation placeholders',()=>{
 const body='Ab1'.repeat(20);
 for(const [kind,sample] of [
  ['anthropic-key','sk-'+'ant-api03-'+body],['google-api-key','AI'+'za'+body.slice(0,35)],['resend-key','r'+'e_'+body.slice(0,8)+'_'+body.slice(0,24)],
  ['slack-token','xo'+'xb-'+body.slice(0,30)],['neon-password','np'+'g_'+body.slice(0,16)],
  ['neon-connection-url','postgresql://app:'+body.slice(0,12)+'@ep-synthetic-1.ap-southeast-1.aws.ne'+'on.tech/db'],
 ])assert.deepEqual(secretKinds(sample),[kind],kind);
 for(const text of ['re_synthetic_key_123','postgresql://rticore_ci:rticore_ci_only@127.0.0.1:5432/x','postgresql://app:password@db.example.invalid/x','npg_','sk-ant-'])assert.deepEqual(secretKinds(text),[],text);
});
