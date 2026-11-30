import { describe, test } from 'node:test';
import { strict as assert } from 'node:assert';
import jsyaml from 'js-yaml';
import { exportToYaml, importFromYaml, validateYaml, yamlObjToJson, keepHashes, loadYaml } from '../../lib/core/yaml.js';

const MAP = `name: Coffee app
users:
  - name: Customer
    color: "#fca5a5"
    step: Browse
activities:
  - name: Order coffee
    color: "#93c5fd"
    step: Browse
steps:
  - Browse
  - name: Pay
    color: "#fecdd3"
    status: done
    points: 3
legend:
  - color: "#fef08a"
    label: Tasks
slices:
  - name: MVP
    cards:
      Browse:
        - name: List drinks
          status: in-progress
          points: 0
          tags:
            - menu
      Pay:
        - name: Card payment
          details: Visa and Mastercard
          url: https://example.com/pay
notes: Remember the oat milk
`;

// YAML -> the map JSON the app uses -> YAML, the way pull, push and diff normalise files
const roundTrip = (yaml) => exportToYaml(yamlObjToJson(jsyaml.load(yaml)));

describe('YAML to map JSON', () => {
  test('reads steps, cards and their fields into positional arrays', () => {
    const json = importFromYaml(MAP);
    assert.equal(json.name, 'Coffee app');
    assert.deepEqual(json.steps.map(s => s.name), ['Browse', 'Pay']);
    assert.deepEqual(json.steps[1], { name: 'Pay', color: '#fecdd3', status: 'done', points: 3 });
    assert.deepEqual(json.users, [[{ name: 'Customer' }], []]);
    assert.deepEqual(json.slices[0].cards[0], [{ name: 'List drinks', status: 'in-progress', points: 0, tags: ['menu'] }]);
    assert.equal(json.slices[0].cards[1][0].url, 'https://example.com/pay');
    assert.equal(json.notes, 'Remember the oat milk');
  });

  test('a spacer becomes a hidden step', () => {
    const json = importFromYaml('name: x\nsteps:\n  - A\n  - spacer\n  - B\n');
    assert.equal(json.steps[1].hidden, true);
  });

  test('numbered duplicate steps, as the server writes them, come back with their real names', () => {
    const json = importFromYaml('name: x\nsteps:\n  - Confirm[0]\n  - Confirm[1]\nslices:\n  - name: MVP\n    cards:\n      Confirm[1]:\n        - name: Review\n');
    assert.deepEqual(json.steps.map(s => s.name), ['Confirm', 'Confirm']);
    assert.deepEqual(json.slices[0].cards, [[], [{ name: 'Review' }]]);
  });

  test('keeps a slice goal and target date', () => {
    const json = importFromYaml('name: x\nsteps:\n  - A\nslices:\n  - name: MVP\n    goal: Ship it\n    targetDate: "2027-01-04"\n');
    assert.equal(json.slices[0].goal, 'Ship it');
    assert.equal(json.slices[0].targetDate, '2027-01-04');
  });
});

describe('round trips', () => {
  test('a map comes back the same after normalising', () => {
    const once = roundTrip(MAP);
    assert.equal(roundTrip(once), once);
    assert.deepEqual(yamlObjToJson(jsyaml.load(once)).slices, importFromYaml(MAP).slices);
  });

  test('steps with the same name are written numbered and come back unchanged', () => {
    const json = { name: 'x', steps: [{ name: 'Confirm' }, { name: 'Confirm' }], slices: [{ name: 'MVP', cards: [[], [{ name: 'Review' }]] }] };
    const yaml = exportToYaml(json);
    assert.deepEqual(jsyaml.load(yaml).steps, ['Confirm[0]', 'Confirm[1]']);
    const back = yamlObjToJson(jsyaml.load(yaml));
    assert.deepEqual(back.steps.map(s => s.name), ['Confirm', 'Confirm']);
    assert.deepEqual(back.slices[0].cards[1], [{ name: 'Review' }]);
  });

  test('cards under a hidden step survive', () => {
    const json = { name: 'x', steps: [{ name: 'Browse' }, { name: '', hidden: true }], slices: [{ name: 'MVP', cards: [[], [{ name: 'Kept' }]] }] };
    assert.deepEqual(yamlObjToJson(jsyaml.load(exportToYaml(json))).slices[0].cards[1], [{ name: 'Kept' }]);
  });

  test('a slice goal and target date survive normalising', () => {
    const yaml = roundTrip('name: x\nsteps:\n  - A\nslices:\n  - name: MVP\n    goal: Ship it\n    targetDate: "2027-01-04"\n');
    assert.match(yaml, /goal: Ship it/);
    assert.match(yaml, /targetDate: ['"]?2027-01-04/);
  });
});

describe('validateYaml', () => {
  const check = (yaml) => validateYaml(jsyaml.load(yaml));

  test('a valid map passes', () => {
    assert.deepEqual(check(MAP), { valid: true, errors: [], warnings: [] });
  });

  test('needs at least one step', () => {
    assert.deepEqual(check('name: x\n').errors, ['Missing or empty "steps" list']);
  });

  test('rejects duplicate step names and cards under unknown steps', () => {
    assert.match(check('name: x\nsteps:\n  - A\n  - A\n').errors[0], /Duplicate step names: A/);
    assert.deepEqual(check('name: x\nsteps:\n  - A\nslices:\n  - name: MVP\n    cards:\n      Nope:\n        - name: Card\n').errors, ['Slice "MVP" references unknown step "Nope"']);
  });

  test('warns about an unknown status but still passes', () => {
    const result = check('name: x\nsteps:\n  - A\nslices:\n  - name: MVP\n    cards:\n      A:\n        - name: Card\n          status: someday\n');
    assert.equal(result.valid, true);
    assert.equal(result.warnings.length, 1);
  });

  test('rejects values of the wrong kind, which stop the story map opening in the browser', () => {
    const card = 'name: x\nsteps:\n  - A\nslices:\n  - name: MVP\n    cards:\n      A:\n        - name: Card\n';
    const bad = [
      [card + '          color: {a: 1}\n', /"color" must be text/],
      [card + '          color: 5\n', /"color" must be text\. Put it in quotes: "5"/],
      [card.replace('name: MVP', 'name: 2026'), /slices\[0\]: "name" must be text\. Put it in quotes: "2026"/],
      ['name: x\nsteps:\n  - A\nslices:\n  - oops\n', /slices\[0\] must be a slice/],
      ['name: x\nsteps:\n  - A\nlegend:\n  - color: "#fef08a"\n    label: 5\n', /legend\[0\]: "label" must be text/],
      ['name: x\nsteps:\n  - A\nlegend: oops\n', /"legend" must be a list/],
      ['name: {a: 1}\nsteps:\n  - A\n', /"name" must be text/],
    ];
    for (const [yaml, message] of bad) {
      const result = check(yaml);
      assert.equal(result.valid, false, yaml);
      assert.match(result.errors.join('\n'), message);
    }
  });

  test('a typo in a status, colour name or points is not an error', () => {
    const result = check('name: x\nsteps:\n  - A\nslices:\n  - name: MVP\n    cards:\n      A:\n        - name: Card\n          status: donee\n          color: purplee\n          points: lots\n');
    assert.equal(result.valid, true);
  });

  test('accepts cards under an unnamed step, as the server does', () => {
    const result = check('name: x\nsteps:\n  - ""\n  - Pay\nslices:\n  - name: MVP\n    cards:\n      "":\n        - name: Card\n');
    assert.deepEqual(result.errors, []);
  });

  test('importFromYaml throws with the validation errors attached', () => {
    assert.throws(() => importFromYaml('name: x\nsteps: []\n'), (err) => err.validationErrors?.length === 1);
  });
});

describe('a # typed without quotes', () => {
  test('a ticket number in a title is kept, where YAML alone would drop it as a comment', () => {
    assert.equal(jsyaml.load('name: Price history (Gitea #12)').name, 'Price history (Gitea');
    assert.equal(loadYaml('name: Price history (Gitea #12)').name, 'Price history (Gitea #12)');
    const map = importFromYaml('steps:\n  - Pay #2\nslices:\n  - name: MVP\n    goal: Ship #12 first\n    cards:\n      Pay #2:\n        - name: Price history (Gitea #12)\n          color: #fca5a5\n          tags:\n            - #urgent');
    assert.equal(map.steps[0].name, 'Pay #2');
    assert.equal(map.slices[0].goal, 'Ship #12 first');
    assert.deepEqual(map.slices[0].cards[0], [{ name: 'Price history (Gitea #12)', color: '#fca5a5', tags: ['#urgent'] }]);
  });

  test('a # followed by a space stays a comment, and is reported with its line', () => {
    const { text, warnings } = keepHashes('name: Coffee App\nsteps:\n  - Pay # moved here');
    assert.deepEqual(jsyaml.load(text), { name: 'Coffee App', steps: ['Pay'] });
    assert.deepEqual(warnings, [{ line: 3, text: '# moved here' }]);
  });

  test('quoted values, bodies written over several lines and links are left as written', () => {
    const yaml = 'name: "Quoted (Gitea #13)"\nsteps:\n  - name: Pay\n    url: https://example.com/page#section\nslices:\n  - name: MVP\n    cards:\n      Pay:\n        - name: Card\n          details: >-\n            See #44, and name: Not a field #55\n          tags: [a, #b]\nnotes: |-\n  name: still the notes #2';
    assert.deepEqual(keepHashes(yaml), { text: yaml, warnings: [] });
  });

  test('a map the CLI wrote reads the same with or without the check', () => {
    const yaml = exportToYaml(importFromYaml(MAP));
    assert.deepEqual(keepHashes(yaml), { text: yaml, warnings: [] });
  });
});

describe('a file written with the older keys', () => {
  const OLD = 'name: x\nsteps:\n  - Pay\nslices:\n  - name: MVP\n    stories:\n      Pay:\n        - name: Card\n          body: Visa and Mastercard\n';

  test('still reads, and is written back with cards and details', () => {
    const json = importFromYaml(OLD);
    assert.deepEqual(json.slices[0].cards[0], [{ name: 'Card', details: 'Visa and Mastercard' }]);
    const yaml = exportToYaml(json);
    assert.match(yaml, /\n {4}cards:\n {6}Pay:\n {8}- name: Card\n {10}details: Visa and Mastercard\n/);
    assert.doesNotMatch(yaml, /stories|body/);
  });

  test('is refused when one place has both the old key and the new one', () => {
    const result = validateYaml(jsyaml.load(OLD.replace('    stories:', '    cards:\n      Pay: []\n    stories:')));
    assert.equal(result.valid, false);
    assert.ok(result.errors.some(line => line.includes('slices[0] has both "cards" and "stories"')));
  });
});
