import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { duplicateReasons, initialGroup, suggestGroups, writeGeneratedFiles } from './generate-baseline-packs';

async function main() {
  const windows = 'Security Baseline for Windows 10 and later';
  assert.equal(initialGroup(windows, 'Administrative Templates Windows Components Internet Explorer Internet Control Panel Security Page Internet Zone'), 'Internet Explorer');
  assert.equal(initialGroup(windows, 'Administrative Templates Windows Components Event Log Service Security'), 'Auditing and Logging');
  assert.equal(initialGroup(windows, 'Administrative Templates Windows Components Remote Desktop Services Remote Desktop Session Host Security'), 'Remote Access');
  assert.equal(initialGroup('Microsoft 365 Apps for Enterprise Security Baseline', 'Microsoft Word 2016\\Word Options\\Security'), 'Word');
  assert.equal(initialGroup('Microsoft 365 Apps for Enterprise Security Baseline', 'Microsoft Office 2016 (Machine)\\Security Settings\\IE Security'), 'Office Shared');
  assert.equal(initialGroup('Security Baseline for Microsoft Edge', 'Microsoft Edge\\SmartScreen settings'), 'Microsoft Edge');
  assert.equal(initialGroup(windows, 'Administrative Templates Windows Components BitLocker Drive Encryption Removable Data Drives'), 'BitLocker');
  // Microsoft's 24H2 template lists one setting twice; the pack must still contain it.
  const template = (id: string, option: string, templateId: string) => ({ id: templateId, settingInstanceTemplate: {
    '@odata.type': '#microsoft.graph.deviceManagementConfigurationChoiceSettingInstanceTemplate', settingDefinitionId: id, settingInstanceTemplateId: templateId,
    choiceSettingValueTemplate: { settingValueTemplateId: templateId, defaultValue: { settingDefinitionOptionId: option, children: [] } },
  } });
  assert.deepEqual(duplicateReasons([template('lsa', 'lsa_1', 't1'), template('other', 'other_1', 't2'), template('lsa', 'lsa_1', 't3')]),
    [undefined, undefined, 'Repeats an earlier setting with the same value']);
  const conflicting = duplicateReasons([template('lsa', 'lsa_1', 't1'), template('lsa', 'lsa_2', 't2')]);
  assert.ok(conflicting.every((reason) => reason?.includes('different values')), 'copies that disagree are both left out');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'baseline-pack-check-'));
  try {
    fs.writeFileSync(path.join(dir, 'Old Name.json'), 'old');
    fs.writeFileSync(path.join(dir, 'unrelated.json'), 'keep');
    writeGeneratedFiles(dir, ['Old Name.json'], new Map([['Old name.json', 'new']]));
    assert.deepEqual(fs.readdirSync(dir).sort(), ['Old name.json', 'unrelated.json']);
    assert.equal(fs.readFileSync(path.join(dir, 'Old name.json'), 'utf8'), 'new');
    assert.equal(fs.readFileSync(path.join(dir, 'unrelated.json'), 'utf8'), 'keep');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'test-key';
  const settings = [{ id: 'public-id', name: 'Public setting', category: 'Public category' }];
  try {
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> };
      assert.deepEqual(JSON.parse(body.messages[1].content), { groups: ['Security'], settings });
      return Response.json({ choices: [{ message: { content: JSON.stringify({ assignments: [{ id: 'public-id', group: 'Security' }] }) } }] });
    };
    assert.equal((await suggestGroups(settings, ['Security'])).get('public-id'), 'Security');
    globalThis.fetch = async () => Response.json({ choices: [{ message: { content: JSON.stringify({ assignments: [{ id: 'public-id', group: 'New Topic' }] }) } }] });
    assert.equal((await suggestGroups(settings, ['Security'])).get('public-id'), 'New Topic');
    globalThis.fetch = async () => Response.json({ choices: [{ message: { content: JSON.stringify({ assignments: [{ id: 'public-id', group: '../unsafe' }] }) } }] });
    await assert.rejects(() => suggestGroups(settings, ['Security']), /invalid/);
    globalThis.fetch = async () => new Response('', { status: 503 });
    await assert.rejects(() => suggestGroups(settings, ['Security']), /503/);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = originalKey;
  }
  console.log('Baseline pack topic checks passed.');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
