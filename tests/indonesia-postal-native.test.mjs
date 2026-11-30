import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePostalCSV,source,version} from '../scripts/import-postal-native.mjs';
test('source is immutable and incomplete CSV fails closed',()=>{
 assert.ok(source.includes(version));
 assert.throws(()=>parsePostalCSV('kode_wilayah,kode_pos\n123,40111\n'));
 assert.throws(()=>parsePostalCSV('kode_wilayah,kode_pos\n"bad'));
});
