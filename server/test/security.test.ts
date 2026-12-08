import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findSecrets, redactSecrets, scanFileSecurity } from '../src/analysis/security.ts';
import { randomSecret } from './fixture.ts';

describe('secret detection and redaction', () => {
  it('masks a detected value everywhere it appears in the file', () => {
    const v = randomSecret();
    const text = [`SECRET_KEY = '${v}'`, `# rotate ${v} before release`, `$ set -x SECRET_KEY "${v}"`, v, 'DEBUG = True'].join('\n');
    const out = redactSecrets('settings.py', text);
    assert.ok(!out.includes(v));
    assert.equal(out.split('\n')[4], 'DEBUG = True');
    assert.equal((out.match(/\[REDACTED /g) ?? []).length, 4);
  });

  it('masks every secret on a line in finding evidence', () => {
    const a = randomSecret();
    const b = randomSecret();
    const text = `connect(password='${a}', api_key='${b}')`;
    const findings = scanFileSecurity('app.py', 'Python', text, null, null).filter((f) => f.rule.startsWith('security/secret-'));
    assert.equal(findings.length, 2);
    for (const f of findings) {
      assert.ok(f.evidence && !f.evidence.includes(a) && !f.evidence.includes(b), `evidence leaks a value: ${f.evidence}`);
    }
  });

  it('masks before truncating long evidence lines, so no partial value survives', () => {
    const v = randomSecret(40);
    const text = `${'x'.repeat(140)} token_secret = "${v}"`;
    const [f] = scanFileSecurity('a.js', 'JavaScript', text, null, null).filter((x) => x.rule.startsWith('security/secret-'));
    assert.ok(f, 'secret not detected');
    assert.ok(!f.evidence!.includes(v.slice(0, 6)), `partial value in evidence: ${f.evidence}`);
  });

  it('re-redacts evidence of other rules on a line that holds a secret', () => {
    const v = randomSecret();
    const text = `ENV API_SECRET="${v}"\nRUN curl https://example.com/install.sh | sh`;
    const findings = scanFileSecurity('Dockerfile', 'Dockerfile', text, null, null);
    assert.ok(findings.length >= 1);
    for (const f of findings) assert.ok(!f.evidence?.includes(v), `${f.rule} leaks the value: ${f.evidence}`);
  });

  it('masks every assignment in a committed .env file', () => {
    const v = randomSecret();
    const out = redactSecrets('.env', `DATABASE_URL=postgres://app:${v}@db:5432/app\nFEATURE_FLAG=on\n# comment stays`);
    assert.ok(!out.includes(v));
    assert.ok(!out.includes('FEATURE_FLAG=on'));
    assert.ok(out.includes('# comment stays'));
  });

  it('masks private key bodies', () => {
    const body = randomSecret(60);
    const out = redactSecrets('id_rsa', `-----BEGIN RSA PRIVATE KEY-----\n${body}\n-----END RSA PRIVATE KEY-----`);
    assert.ok(!out.includes(body));
  });

  it('ignores placeholders, environment lookups and field names', () => {
    const text = [
      "password = 'changeme'",
      "api_key = os.environ['API_KEY']",
      "SECRET_KEY = '<your-secret-here>'",
      "password_field = 'password_confirmation'",
      'token = process.env.TOKEN',
    ].join('\n');
    assert.deepEqual(findSecrets(text), []);
  });

  it('returns offsets and masked strings only', () => {
    const v = randomSecret();
    const [m] = findSecrets(`client_secret: "${v}"`);
    assert.ok(m);
    assert.ok(!JSON.stringify(m).includes(v));
  });
});
