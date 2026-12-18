const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

async function main() {
  const handlers = {};
  const nodes = {};
  const buttons = [{disabled: false}, {disabled: false}];
  let focusedId = null;
  function node(id) {
    return nodes[id] ||= {
      value: '', hidden: false, textContent: '', children: [],
      addEventListener(event, callback) { handlers[`${id}:${event}`] = callback; },
      replaceChildren(...children) { this.children = children; },
      append(...children) {
        children.forEach(child => { child.parent = this; });
        this.children.push(...children);
      },
      remove() {
        if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this);
      },
      attributes: {},
      setAttribute(name, value) { this.attributes[name] = value; }, reset() { this.values = {}; },
      querySelectorAll() { return buttons; },
      querySelector() { return node('save-button'); },
      focus() { focusedId = id; },
    };
  }
  let mode = 'signed-out';
  let failLogout = false;
  let deferLogout = false;
  let resolveLogout;
  let failList = false;
  let deferList = false;
  const pendingLists = [];
  let unreadableList = false;
  let networkFailure = false;
  let unexpectedError;
  let emptyList = false;
  let listSize = 1;
  let total = 1;
  const listRequests = [];
  const authRequests = [];
  let deferLogin = false;
  let resolveLogin;
  let confirmDelete = true;
  const confirmationMessages = [];
  let deleteRequests = 0;
  let resolveDelete;
  let createRequests = 0;
  let resolveCreate;
  let createPayload;
  let patchRequests = 0;
  let resolvePatch;
  const fetch = async (path, options = {}) => {
    if (unexpectedError !== undefined) return {ok: false, status: 500, json: async () => unexpectedError};
    if (networkFailure) throw new TypeError('Failed to fetch');
    if (options.method === 'PATCH') {
      patchRequests++;
      return new Promise(resolve => { resolvePatch = resolve; });
    }
    if (options.method === 'DELETE') {
      deleteRequests++;
      return new Promise(resolve => { resolveDelete = resolve; });
    }
    if (options.method === 'POST' && path === '/api/applications') {
      createRequests++;
      createPayload = JSON.parse(options.body);
      return new Promise(resolve => { resolveCreate = resolve; });
    }
    if (options.method === 'POST' && path.startsWith('/api/auth/')) authRequests.push(path);
    if (deferLogin && path === '/api/auth/login') return new Promise(resolve => { resolveLogin = resolve; });
    if (options.method === 'POST') assert.equal(options.headers['X-JobTrack'], '1');
    let status = 200;
    let payload;
    if (path === '/api/auth/me') {
      if (mode === 'signed-in') payload = {username: 'alice'};
      else { status = 401; payload = {detail: 'Please sign in.'}; }
    }
    else if (path === '/api/auth/login' && mode === 'throttled') {
      status = 429; payload = {detail: 'Too many sign-in attempts. Try again in a minute.'};
    } else if (path === '/api/auth/login' && mode === 'signed-out') {
      status = 401; payload = {detail: 'Invalid username or password.'};
    } else if (path === '/api/auth/register') { mode = 'signed-in'; payload = {username: 'alice'}; }
    else if (path === '/api/auth/logout') {
      if (deferLogout) return new Promise(resolve => { resolveLogout = resolve; });
      status = failLogout ? 500 : 204; payload = {detail: 'Try again.'};
    } else if (mode === 'expired') { status = 401; payload = {detail: 'Please sign in.'}; }
    else if (path.startsWith('/api/applications')) {
      listRequests.push(path);
      if (deferList) return new Promise(resolve => pendingLists.push(resolve));
      if (failList) return {ok: false, status: 500, json: async () => ({detail: 'Could not load applications.'})};
      if (unreadableList) return {ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); }};
      payload = emptyList ? [] : Array.from({length: listSize}, (_, index) =>
        ({company: 'Private Company', role: 'Engineer', status: 'saved', url: 'https://example.com/jobs/1', id: index + 1}));
    } else if (path === '/api/stats') { payload = {total, by_status: {applied: 0, interview: 0, offer: 0}}; }
    else throw new Error(`Unexpected request: ${path}`);
    return {ok: status < 400, status, json: async () => payload};
  };
  const context = vm.createContext({
    document: {getElementById: node, createElement: (tagName) => ({
      ...node(Symbol()), tagName, events: {},
      addEventListener(name, callback) { this.events[name] = callback; },
    })},
    window: {confirm: message => { confirmationMessages.push(message); return confirmDelete; }},
    fetch, URLSearchParams, setTimeout, clearTimeout,
    FormData: class { constructor(form) { return Object.entries(form.values || {}); } },
  });
  vm.runInContext(fs.readFileSync('web/app.js', 'utf8'), context);
  const followUp = (date, status = 'applied') => vm.runInContext(
    `followUpLabel(${JSON.stringify({follow_up_date: date, status})}, new Date(2026, 10, 11, 0, 5))`, context);
  assert.equal(followUp(null), 'No follow-up date');
  assert.equal(followUp('2026-11-10'), 'Follow up: 2026-11-10 — Overdue');
  assert.equal(followUp('2026-11-11'), 'Follow up: 2026-11-11 — Today');
  assert.equal(followUp('2026-11-12'), 'Follow up: 2026-11-12 — Tomorrow');
  assert.equal(followUp('2026-11-13'), 'Follow up: 2026-11-13');
  assert.equal(vm.runInContext(
    'followUpLabel({follow_up_date: "2027-01-01", status: "applied"}, new Date(2026, 11, 31, 23, 30))', context),
    'Follow up: 2027-01-01 — Tomorrow');
  for (const status of ['offer', 'rejected']) {
    assert.equal(followUp('2026-11-10', status), 'Follow up: 2026-11-10');
    assert.equal(followUp('2026-11-11', status), 'Follow up: 2026-11-11');
    assert.equal(followUp('2026-11-12', status), 'Follow up: 2026-11-12');
  }
  await new Promise(setImmediate);
  assert.equal(node('tracker').hidden, true);
  assert.equal(node('auth-panel').hidden, false);
  const password = node('auth-password');
  for (const payload of [null, {detail: {}}, {detail: [null, {msg: 'Missing location'}]}, {detail: []}]) {
    unexpectedError = payload;
    await assert.rejects(vm.runInContext('request("/api/stats")', context),
      {message: 'The request failed. Please try again.'});
  }
  unexpectedError = {detail: [{loc: ['body', 'company'], msg: 'Required'}]};
  await assert.rejects(vm.runInContext('request("/api/stats")', context), {message: 'company: Required'});
  unexpectedError = undefined;
  handlers['auth-password:keydown']({getModifierState: key => key === 'CapsLock'});
  assert.equal(node('caps-lock-hint').hidden, false);
  handlers['auth-password:keyup']({getModifierState: () => false});
  assert.equal(node('caps-lock-hint').hidden, true);
  handlers['auth-password:keydown']({getModifierState: () => true});
  handlers['auth-password:blur']();
  assert.equal(node('caps-lock-hint').hidden, true);
  handlers['auth-password:keydown']({});
  assert.equal(node('caps-lock-hint').hidden, true);
  password.value = 'a-long-test-password';
  assert.equal(password.type, 'password');
  handlers['toggle-password:click']();
  assert.equal(password.type, 'text');
  assert.equal(password.value, 'a-long-test-password');
  assert.equal(node('toggle-password').textContent, 'Hide password');
  assert.equal(node('toggle-password').attributes['aria-pressed'], 'true');
  handlers['toggle-password:click']();
  assert.equal(password.type, 'password');
  assert.equal(node('toggle-password').textContent, 'Show password');
  assert.equal(node('toggle-password').attributes['aria-pressed'], 'false');
  const form = node('auth-form');
  handlers['toggle-password:click']();
  handlers['auth-password:keydown']({key: 'Escape', isComposing: true});
  assert.equal(password.type, 'text');
  handlers['auth-password:keydown']({key: 'Escape'});
  assert.equal(password.type, 'password');
  assert.equal(password.value, 'a-long-test-password');
  assert.equal(node('toggle-password').attributes['aria-pressed'], 'false');
  assert.equal(node('toggle-password').textContent, 'Show password');
  form.values = {username: 'alice', password: 'a-long-test-password'};
  deferLogin = true;
  const pendingLogin = handlers['auth-form:submit']({preventDefault() {}, currentTarget: form, submitter: {value: 'login'}});
  assert.equal(form.attributes['aria-busy'], 'true');
  assert.equal(buttons.every(button => button.disabled), true);
  const requestsDuringLogin = authRequests.length;
  await handlers['auth-form:submit']({preventDefault() {}, currentTarget: form, submitter: {value: 'register'}});
  assert.equal(authRequests.length, requestsDuringLogin);
  resolveLogin({ok: false, status: 401, json: async () => ({detail: 'Invalid username or password.'})});
  await pendingLogin;
  assert.equal(form.attributes['aria-busy'], 'false');
  assert.equal(buttons.every(button => !button.disabled), true);
  assert.equal(form.values.username, 'alice');
  deferLogin = false;
  await handlers['auth-form:submit']({preventDefault() {}, currentTarget: form, submitter: {value: 'login'}});
  assert.equal(node('tracker').hidden, true);
  assert.equal(node('notice').textContent, 'Invalid username or password.');
  assert.equal(node('notice').attributes.role, 'alert');
  assert.equal(node('notice').attributes['aria-live'], 'assertive');
  assert.equal(buttons.every(button => !button.disabled), true);
  for (const submitter of [null, undefined]) {
    await handlers['auth-form:submit']({preventDefault() {}, currentTarget: form, submitter});
    assert.equal(authRequests.at(-1), '/api/auth/login');
    assert.equal(node('notice').textContent, 'Invalid username or password.');
    assert.equal(node('tracker').hidden, true);
    assert.equal(buttons.every(button => !button.disabled), true);
  }
  networkFailure = true;
  const connectionMessage = 'Could not connect to JobTrack. Check that the server is running and try again.';
  await handlers['auth-form:submit']({preventDefault() {}, currentTarget: form, submitter: {value: 'login'}});
  assert.equal(node('notice').textContent, connectionMessage);
  assert.equal(node('notice').hidden, false);
  assert.equal(node('notice').className, 'notice error');
  assert.equal(form.values.username, 'alice');
  assert.equal(form.values.password, 'a-long-test-password');
  assert.equal(buttons.every(button => !button.disabled), true);
  networkFailure = false;
  mode = 'throttled';
  await handlers['auth-form:submit']({preventDefault() {}, currentTarget: form, submitter: {value: 'login'}});
  assert.equal(node('notice').textContent, 'Too many sign-in attempts. Try again in a minute.');
  assert.equal(node('notice').hidden, false);
  assert.equal(node('notice').className, 'notice error');
  assert.equal(node('tracker').hidden, true);
  assert.equal(buttons.every(button => !button.disabled), true);
  handlers['toggle-password:click']();
  await handlers['auth-form:submit']({preventDefault() {}, currentTarget: form, submitter: {value: 'register'}});
  assert.equal(authRequests.at(-1), '/api/auth/register');
  assert.equal(node('notice').textContent, 'Account created. You are signed in.');
  assert.equal(focusedId, 'company');
  assert.equal(password.type, 'password');
  assert.equal(node('toggle-password').attributes['aria-pressed'], 'false');
  assert.equal(node('tracker').hidden, false);
  assert.equal(node('auth-panel').hidden, true);
  assert.equal(node('account-name').textContent, 'Signed in as alice');
  assert.equal(node('total').textContent, 1);
  failList = true;
  await handlers['auth-form:submit']({preventDefault() {}, currentTarget: form, submitter: {value: 'register'}});
  assert.equal(node('tracker').hidden, false);
  assert.equal(node('notice').textContent,
    'You are signed in, but applications could not load. Use Refresh to try again.');
  assert.equal(buttons.every(button => !button.disabled), true);
  failList = false;
  await vm.runInContext('load()', context);
  const stageSelect = node('applications').children[0].children[0].children[1];
  stageSelect.value = 'interview';
  const failedStageChange = stageSelect.events.change();
  assert.equal(stageSelect.disabled, true);
  await stageSelect.events.change();
  assert.equal(patchRequests, 1);
  resolvePatch({ok: false, status: 500, json: async () => ({detail: 'Stage save failed.'})});
  await failedStageChange;
  assert.equal(stageSelect.value, 'saved');
  assert.equal(stageSelect.disabled, false);
  assert.equal(node('notice').textContent, 'Stage save failed.');
  stageSelect.value = 'interview';
  const savedStageChange = stageSelect.events.change();
  failList = true;
  resolvePatch({ok: true, status: 200, json: async () => ({status: 'interview'})});
  await savedStageChange;
  assert.equal(stageSelect.value, 'interview');
  assert.equal(stageSelect.disabled, false);
  assert.equal(node('notice').textContent,
    'Stage saved, but the list could not refresh. Use Refresh to reload applications.');
  failList = false;
  const applicationForm = node('application-form');
  stageSelect.value = 'offer';
  const successfulStageChange = stageSelect.events.change();
  resolvePatch({ok: true, status: 200, json: async () => ({status: 'offer'})});
  await successfulStageChange;
  assert.equal(node('notice').textContent, 'Engineer at Private Company moved to Offer.');
  assert.equal(node('notice').className, 'notice');
  applicationForm.values = {company: 'New Company', role: 'Engineer', follow_up_date: ''};
  const submitApplication = () => handlers['application-form:submit']({preventDefault() {}, currentTarget: applicationForm});
  focusedId = 'notes';
  const pendingSave = submitApplication();
  assert.equal(applicationForm.attributes['aria-busy'], 'true');
  assert.equal(node('save-button').disabled, true);
  assert.equal(node('save-button').textContent, 'Saving…');
  assert.equal(createPayload.follow_up_date, null);
  await submitApplication();
  assert.equal(createRequests, 1);
  resolveCreate({ok: false, status: 500, json: async () => ({detail: 'Could not save application.'})});
  await pendingSave;
  assert.equal(applicationForm.attributes['aria-busy'], 'false');
  assert.equal(focusedId, 'notes');
  assert.equal(applicationForm.values.company, 'New Company');
  assert.equal(node('notice').textContent, 'Could not save application.');
  assert.equal(node('save-button').disabled, false);
  assert.equal(node('save-button').textContent, 'Save application');
  const retriedSave = submitApplication();
  node('stage').value = 'rejected';
  assert.equal(createRequests, 2);
  resolveCreate({ok: true, status: 201, json: async () => ({id: 2})});
  await retriedSave;
  assert.equal(applicationForm.attributes['aria-busy'], 'false');
  assert.equal(focusedId, 'company');
  assert.deepEqual(applicationForm.values, {});
  assert.equal(node('notice').textContent,
    'Application saved. Your filters are still active; use Clear filters if it is not visible.');
  assert.equal(node('stage').value, 'rejected');
  node('stage').value = '';
  assert.equal(node('notice').attributes.role, 'status');
  assert.equal(node('notice').attributes['aria-live'], 'polite');
  applicationForm.values = {company: 'Saved before refresh', role: 'Engineer', follow_up_date: ''};
  focusedId = 'notes';
  const saveWithFailedRefresh = submitApplication();
  failList = true;
  resolveCreate({ok: true, status: 201, json: async () => ({id: 3})});
  await saveWithFailedRefresh;
  assert.equal(focusedId, 'company');
  assert.equal(createRequests, 3);
  assert.deepEqual(applicationForm.values, {});
  assert.equal(node('notice').textContent,
    'Application saved, but the list could not refresh. Use Refresh to reload applications.');
  assert.equal(node('notice').className, 'notice error');
  assert.equal(node('save-button').disabled, false);
  failList = false;
  assert.equal(node('save-button').disabled, false);
  assert.equal(node('save-button').textContent, 'Save application');
  const remove = node('applications').children[0].children.at(-1).children.at(-1);
  assert.equal(remove.attributes['aria-label'], 'Delete application for Engineer at Private Company');
  const roleLink = node('applications').children[0].children.at(-1).children.find(child => child.tagName === 'a');
  assert.equal(roleLink.attributes['aria-label'], 'View Engineer at Private Company (opens in a new tab)');
  assert.equal(roleLink.href, 'https://example.com/jobs/1');
  assert.equal(roleLink.target, '_blank');
  assert.equal(roleLink.rel, 'noopener noreferrer');
  focusedId = 'delete-button';
  confirmDelete = false;
  await remove.events.click();
  assert.equal(confirmationMessages.at(-1),
    'Delete the application for Engineer at Private Company? This cannot be undone.');
  assert.equal(deleteRequests, 0);
  assert.equal(focusedId, 'delete-button');
  confirmDelete = true;
  const pendingDelete = remove.events.click();
  assert.equal(remove.disabled, true);
  assert.equal(remove.textContent, 'Deleting…');
  await remove.events.click();
  assert.equal(deleteRequests, 1);
  resolveDelete({ok: false, status: 500, json: async () => ({detail: 'Could not delete application.'})});
  await pendingDelete;
  assert.equal(remove.disabled, false);
  assert.equal(remove.textContent, 'Delete');
  assert.equal(node('notice').textContent, 'Could not delete application.');
  assert.equal(focusedId, 'delete-button');
  assert.equal(node('applications').children.length, 1);
  const retryDelete = remove.events.click();
  assert.equal(deleteRequests, 2);
  emptyList = true;
  total = 0;
  resolveDelete({ok: true, status: 204});
  await retryDelete;
  assert.equal(node('notice').textContent, 'Application deleted.');
  assert.equal(focusedId, 'search');
  assert.equal(node('total').textContent, 0);
  emptyList = false;
  total = 1;
  await vm.runInContext('load()', context);
  const deletedCard = node('applications').children[0];
  const secondRemove = deletedCard.children.at(-1).children.at(-1);
  focusedId = 'second-delete-button';
  const deleteWithFailedRefresh = secondRemove.events.click();
  failList = true;
  resolveDelete({ok: true, status: 204});
  await deleteWithFailedRefresh;
  assert.equal(node('applications').children.includes(deletedCard), false);
  assert.equal(secondRemove.disabled, true);
  assert.equal(focusedId, 'search');
  assert.equal(secondRemove.textContent, 'Deleted');
  assert.equal(node('notice').textContent,
    'Application deleted, but the list could not refresh. Use Refresh to reload applications.');
  await secondRemove.events.click();
  assert.equal(deleteRequests, 3);
  failList = false;
  await vm.runInContext('load()', context);
  assert.equal(node('application-summary').textContent,
    'Showing 1 matching application. Statistics cover your whole tracker.');
  listSize = 100;
  total = 125;
  await vm.runInContext('load()', context);
  assert.equal(node('application-summary').textContent,
    'Showing the first 100 matching applications. Narrow your filters or use Download CSV for all matches. Statistics cover your whole tracker.');
  listSize = 2;
  await vm.runInContext('load()', context);
  assert.equal(node('application-summary').textContent,
    'Showing 2 matching applications. Statistics cover your whole tracker.');
  listSize = 1;
  emptyList = true;
  total = 0;
  await vm.runInContext('load()', context);
  assert.equal(node('application-summary').textContent,
    'Showing 0 matching applications. Statistics cover your whole tracker.');
  assert.equal(node('applications').children[0].textContent,
    'No applications yet. Add your first opportunity using the form.');
  total = 1;
  node('search').value = 'No match';
  await vm.runInContext('load()', context);
  assert.equal(node('applications').children[0].textContent,
    'No applications match these filters. Try another search or use Clear filters.');
  assert.equal(node('total').textContent, 1);
  emptyList = false;
  await handlers['clear-filters:click']();
  assert.equal(node('applications').children[0].tagName, 'article');
  node('search').value = 'Combined search';
  const requestsBeforeComposition = listRequests.length;
  handlers['search:input']();
  handlers['search:compositionstart']();
  handlers['search:input']({isComposing: true});
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(listRequests.length, requestsBeforeComposition);
  node('search').value = 'Completed composition';
  handlers['search:compositionend']();
  handlers['search:input']({isComposing: false});
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(listRequests.length, requestsBeforeComposition + 1);
  assert.equal(new URL(listRequests.at(-1), 'http://localhost').searchParams.get('search'), 'Completed composition');
  node('search').value = 'Combined search';
  handlers['search:input']();
  node('stage').value = 'applied';
  const requestsBeforeStage = listRequests.length;
  await handlers['stage:change']();
  const stageUrl = new URL(listRequests.at(-1), 'http://localhost');
  assert.equal(stageUrl.searchParams.get('search'), 'Combined search');
  assert.equal(stageUrl.searchParams.get('status'), 'applied');
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(listRequests.length, requestsBeforeStage + 1);
  node('search').value = 'Private & Co';
  node('stage').value = 'interview';
  handlers['search:input']();
  const requestsBeforeClear = listRequests.length;
  focusedId = 'clear-filters';
  await handlers['clear-filters:click']();
  assert.equal(focusedId, 'search');
  assert.equal(node('search').value, '');
  assert.equal(node('stage').value, '');
  const clearedUrl = new URL(listRequests.at(-1), 'http://localhost');
  assert.equal(clearedUrl.searchParams.get('search'), '');
  assert.equal(clearedUrl.searchParams.has('status'), false);
  assert.equal(node('notice').hidden, true);
  assert.equal(node('notice').attributes.role, 'status');
  assert.equal(node('notice').attributes['aria-live'], 'polite');
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(listRequests.length, requestsBeforeClear + 1);
  node('search').value = 'Keyboard search';
  node('stage').value = 'offer';
  const requestsBeforeEnter = listRequests.length;
  for (const key of ['Enter', 'Escape']) {
    for (const composition of [{isComposing: true}, {keyCode: 229}]) {
      await handlers['search:keydown']({key, ...composition,
        preventDefault() { throw new Error('Composition keys must keep their default behavior'); }});
      assert.equal(node('search').value, 'Keyboard search');
      assert.equal(node('stage').value, 'offer');
      assert.equal(listRequests.length, requestsBeforeEnter);
    }
  }
  handlers['search:input']();
  let enterPrevented = false;
  await handlers['search:keydown']({key: 'Enter', preventDefault() { enterPrevented = true; }});
  assert.equal(enterPrevented, true);
  assert.equal(node('search').value, 'Keyboard search');
  const enterUrl = new URL(listRequests.at(-1), 'http://localhost');
  assert.equal(enterUrl.searchParams.get('search'), 'Keyboard search');
  assert.equal(enterUrl.searchParams.get('status'), 'offer');
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(listRequests.length, requestsBeforeEnter + 1);
  await handlers['search:keydown']({key: 'ArrowLeft', preventDefault() { throw new Error('Arrow keys must keep their default behavior'); }});
  assert.equal(listRequests.length, requestsBeforeEnter + 1);
  failList = true;
  await handlers['search:keydown']({key: 'Enter', preventDefault() {}});
  assert.equal(node('notice').textContent, 'Could not load applications.');
  failList = false;
  const requestsBeforeEscape = listRequests.length;
  let escapePrevented = false;
  handlers['search:input']();
  await handlers['search:keydown']({key: 'Escape', preventDefault() { escapePrevented = true; }});
  assert.equal(escapePrevented, true);
  assert.equal(node('search').value, '');
  assert.equal(node('stage').value, '');
  assert.equal(new URL(listRequests.at(-1), 'http://localhost').searchParams.has('status'), false);
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(listRequests.length, requestsBeforeEscape + 1);
  const previousCard = node('applications').children[0];
  unreadableList = true;
  await handlers['refresh:click']();
  assert.equal(node('notice').textContent,
    'JobTrack returned an unreadable response. Refresh to check the latest data.');
  assert.equal(node('notice').className, 'notice error');
  assert.equal(node('applications').children[0], previousCard);
  assert.equal(node('refresh').disabled, false);
  assert.equal(node('refresh').textContent, 'Refresh');
  unreadableList = false;
  failList = true;
  await handlers['clear-filters:click']();
  assert.equal(node('notice').textContent, 'Could not load applications.');
  assert.equal(node('applications').attributes['aria-busy'], 'false');
  assert.equal(node('notice').className, 'notice error');
  node('search').value = 'Private & Co';
  node('stage').value = 'interview';
  await handlers['refresh:click']();
  assert.equal(node('notice').textContent, 'Could not load applications.');
  assert.equal(node('refresh').disabled, false);
  assert.equal(node('refresh').textContent, 'Refresh');
  failList = false;
  const pendingRefresh = handlers['refresh:click']();
  assert.equal(node('refresh').disabled, true);
  assert.equal(node('refresh').textContent, 'Refreshing…');
  const requestsDuringRefresh = listRequests.length;
  await handlers['refresh:click']();
  assert.equal(listRequests.length, requestsDuringRefresh);
  await pendingRefresh;
  const refreshedUrl = new URL(listRequests.at(-1), 'http://localhost');
  assert.equal(refreshedUrl.searchParams.get('search'), 'Private & Co');
  assert.equal(refreshedUrl.searchParams.get('status'), 'interview');
  assert.equal(node('search').value, 'Private & Co');
  assert.equal(node('stage').value, 'interview');
  assert.equal(node('notice').textContent, 'Applications refreshed.');
  assert.equal(node('refresh').disabled, false);
  assert.equal(node('refresh').textContent, 'Refresh');
  focusedId = 'logout';
  networkFailure = true;
  await handlers['logout:click']();
  assert.equal(focusedId, 'logout');
  assert.equal(node('notice').textContent, connectionMessage);
  assert.equal(node('tracker').hidden, false);
  assert.equal(node('account-name').textContent, 'Signed in as alice');
  assert.equal(node('logout').disabled, false);
  networkFailure = false;
  failLogout = true;
  deferLogout = true;
  const pendingLogout = handlers['logout:click']();
  assert.equal(node('logout').disabled, true);
  assert.equal(node('logout').textContent, 'Signing out…');
  const requestsDuringLogout = authRequests.length;
  await handlers['logout:click']();
  assert.equal(authRequests.length, requestsDuringLogout);
  resolveLogout({ok: false, status: 500, json: async () => ({detail: 'Try again.'})});
  await pendingLogout;
  assert.equal(node('logout').disabled, false);
  assert.equal(node('logout').textContent, 'Sign out');
  deferLogout = false;
  assert.equal(node('tracker').hidden, false);
  assert.equal(node('notice').textContent, 'Try again.');
  failLogout = false;
  node('search').value = 'Pending search';
  handlers['search:input']();
  const requestsBeforeLogout = listRequests.length;
  vm.runInContext('setPasswordVisibility(true)', context);
  await handlers['logout:click']();
  assert.equal(password.type, 'password');
  assert.equal(node('tracker').hidden, true);
  assert.equal(node('applications').children.length, 0);
  assert.equal(node('total').textContent, '0');
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(listRequests.length, requestsBeforeLogout);
  assert.equal(node('notice').textContent, 'Signed out.');
  assert.equal(focusedId, 'auth-username');
  assert.equal(node('logout').disabled, false);
  assert.equal(node('logout').textContent, 'Sign out');
  assert.equal(node('application-summary').textContent, '');
  vm.runInContext('showAccount({username:"alice"})', context);
  mode = 'expired';
  await vm.runInContext('load().catch(() => {})', context);
  assert.equal(node('tracker').hidden, true);
  assert.equal(node('applications').children.length, 0);
  mode = 'signed-in';
  failList = true;
  await vm.runInContext('restoreSession()', context);
  assert.equal(node('tracker').hidden, false);
  assert.equal(node('auth-panel').hidden, true);
  assert.equal(node('account-name').textContent, 'Signed in as alice');
  assert.equal(node('notice').textContent, 'Could not load applications.');
  failList = false;
  await handlers['refresh:click']();
  assert.equal(node('notice').textContent, 'Applications refreshed.');
  assert.equal(node('applications').children[0].tagName, 'article');
  mode = 'signed-out';
  await vm.runInContext('restoreSession()', context);
  assert.equal(node('tracker').hidden, true);
  assert.equal(node('auth-panel').hidden, false);
  mode = 'signed-in';
  vm.runInContext('showAccount({username:"alice"})', context);
  deferList = true;
  const olderLoad = vm.runInContext('load()', context);
  const newerLoad = vm.runInContext('load()', context);
  assert.equal(node('applications').attributes['aria-busy'], 'true');
  pendingLists.shift()({ok: true, status: 200, json: async () => []});
  await olderLoad;
  assert.equal(node('applications').attributes['aria-busy'], 'true');
  pendingLists.shift()({ok: true, status: 200, json: async () => []});
  await newerLoad;
  assert.equal(node('applications').attributes['aria-busy'], 'false');
  const staleSearch = handlers['stage:change']();
  const currentSearch = handlers['stage:change']();
  const resolveStaleSearch = pendingLists.shift();
  pendingLists.shift()({ok: true, status: 200, json: async () => []});
  await currentSearch;
  vm.runInContext('notify("Current results loaded.")', context);
  const currentSummary = node('application-summary').textContent;
  resolveStaleSearch({ok: false, status: 500, json: async () => ({detail: 'Outdated search failed.'})});
  await staleSearch;
  assert.equal(node('notice').textContent, 'Current results loaded.');
  assert.equal(node('application-summary').textContent, currentSummary);
  assert.equal(node('applications').attributes['aria-busy'], 'false');
  const loadBeforeSignOut = vm.runInContext('load()', context);
  vm.runInContext('showAccount(null)', context);
  assert.equal(node('applications').attributes['aria-busy'], 'false');
  pendingLists.shift()({ok: true, status: 200, json: async () => []});
  await loadBeforeSignOut;
  assert.equal(node('applications').children.length, 0);
  assert.equal(node('tracker').hidden, true);
  console.log('Frontend checks passed, including session restoration and list-load recovery.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
