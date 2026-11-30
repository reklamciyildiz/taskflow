// Usage: node scripts/test-board-table-browser.cjs <playwright-core directory> <chromium executable>
// Isolated component E2E, NOT a production-session or live Supabase test.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const esbuild = require('esbuild');
const postcss = require('postcss');
const tailwind = require('tailwindcss');

async function main() {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'axiom-board-table-qa-'));
  const fixture = path.resolve('scripts/fixtures/board-table.tsx');
  await esbuild.build({ entryPoints: [fixture], outfile: path.join(output, 'app.js'), bundle: true, platform: 'browser', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [{ name: 'workspace-fixture', setup(build) {
      build.onResolve({ filter: /components\/(TaskContext|CreateProjectModal|CreateTaskModal|EditGeneralBoardModal)$/ }, () => ({ path: fixture }));
      // The standalone fixture uses the app's locale context but never authenticates.
      // Isolate NextAuth instead of bundling its Node process dependencies into Chromium.
      build.onResolve({ filter: /^next-auth\/react$/ }, () => ({ path: 'next-auth-react', namespace: 'fixture-auth' }));
      build.onLoad({ filter: /.*/, namespace: 'fixture-auth' }, () => ({ contents: "export function useSession(){ return { data:null, status:'unauthenticated' }; } export async function signIn(){ return undefined; } export async function signOut(){ return undefined; } export function SessionProvider({children}){ return children; }", loader: 'js' }));
    } }],
  });
  const css = await postcss([tailwind('./tailwind.config.ts')]).process(fs.readFileSync('app/globals.css', 'utf8'), { from: 'app/globals.css' });
  fs.writeFileSync(path.join(output, 'app.css'), css.css);
  const server = http.createServer((req, res) => {
    if (req.url === '/app.js' || req.url === '/app.css') {
      res.setHeader('Content-Type', req.url.endsWith('.css') ? 'text/css' : 'text/javascript');
      res.end(fs.readFileSync(path.join(output, req.url.slice(1))));
    } else { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><html class="dark"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body class="bg-background text-foreground"><div id="root"></div><script src="/app.js"></script></body></html>'); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { chromium } = require(path.resolve(process.argv[2]));
  const browser = await chromium.launch({ executablePath: path.resolve(process.argv[3]), headless: true });
  const errors = [];
  let checks = 0;
  try {
    for (const width of [320, 375, 430, 768, 1440]) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: width < 768 });
      page.on('pageerror', error => errors.push(error.stack || error.message));
      // The fixture intentionally returns HTTP 500 during rollback tests: those network
      // console messages are expected; retain unexpected console and React errors.
      page.on('console', message => {
        if (message.type() !== 'error') return;
        const detail = message.text();
        if (!/^Failed to load resource: the server responded with a status of 500 \(Internal Server Error\)$/.test(detail)) errors.push(detail);
      });
      let failNext = false;
      let failProperty = false;
      let readDelay = 0;
      let taskWriteDelay = 120;
      let preferencePatchDelay = 0;
      let savedProcessOrder = [];
      let values = [];
      const property = { id: 'region', project_id: 'p1', name: 'Region', type: 'single_select', position: 0, archived_at: null };
      const option = { id: 'eu', project_id: 'p1', property_id: 'region', label: 'Europe', color: 'blue', position: 0, archived_at: null };
      await page.route('**/api/users/preferences', async route => {
        if (route.request().method() === 'PATCH') {
          if (preferencePatchDelay) await new Promise(resolve => setTimeout(resolve, preferencePatchDelay));
          const body = route.request().postDataJSON();
          if (body.processOrder) savedProcessOrder = body.processOrder;
        }
        await route.fulfill({ json: { success: true, data: {
          processOrderByTeam: savedProcessOrder.length ? { team: savedProcessOrder } : {},
        } } });
      });
      await page.route('**/api/projects/*/properties?*', async route => {
        const data = { properties: [property], options: [option], values: [...values] };
        if (readDelay) await new Promise(resolve => setTimeout(resolve, readDelay));
        await route.fulfill({ json: { data } });
      });
      await page.route('**/api/tasks/*/properties', async route => {
        await new Promise(resolve => setTimeout(resolve, 120));
        if (failProperty) { failProperty = false; await route.fulfill({ status: 500, json: { error: 'Property save failed' } }); return; }
        const { propertyId, optionId } = route.request().postDataJSON();
        const taskId = route.request().url().split('/').at(-2);
        values = values.filter(value => value.task_id !== taskId || value.property_id !== propertyId);
        if (optionId) values.push({ task_id: taskId, property_id: propertyId, option_id: optionId, project_id: 'p1' });
        await route.fulfill({ json: { success: true } });
      });
      await page.route('**/api/tasks/dependency-summary?*', route => route.fulfill({ json: { success: true, data: {
        dense6: { blocked: true, ready: false, blocking: false, hasPredecessors: true },
      } } }));
      await page.route('**/fixture/tasks/*', async route => {
        const fail = failNext; failNext = false;
        await new Promise(resolve => setTimeout(resolve, taskWriteDelay));
        await route.fulfill({ status: fail ? 500 : 200, json: { success: !fail } });
      });
      const noOverflow = async label => {
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${width}px ${label}: document overflow`); checks++;
      };
      await page.goto(`http://127.0.0.1:${server.address().port}`);
      const checkbox = page.getByRole('checkbox', { name: 'Mark Open Action complete', exact: true });
      await checkbox.waitFor().catch(async error => {
        throw new Error('Board fixture did not render the completion control. Browser errors: '+JSON.stringify(errors)+'; page text: '+(await page.locator('body').innerText()).slice(0,600),{cause:error});
      });
      await noOverflow('Table');
      assert.equal(await checkbox.isChecked(), false);
      assert.equal(await page.getByRole('checkbox', { name: 'Mark Closed Action open', exact: true }).isChecked(), true);
      assert.equal(await page.getByRole('checkbox', { name: 'Mark Category Action complete', exact: true }).isChecked(), false); checks += 3;
      await checkbox.click();
      await page.getByRole('button', { name: 'Reddedildi', exact: true }).click();
      await page.waitForFunction(() => window.qa.tasks.find(task => task.id === 'a').status === 'rejected');
      await page.waitForTimeout(200);
      await page.getByRole('checkbox', { name: 'Mark Open Action open', exact: true }).click();
      await page.getByRole('button', { name: 'Yapılacaklar', exact: true }).click();
      await page.waitForTimeout(200); checks += 2;
      const priority = page.getByRole('combobox', { name: 'Priority for Open Action', exact: true });
      failNext = true;
      await priority.click(); await page.getByRole('option', { name: 'High', exact: true }).click();
      await page.waitForFunction(() => window.qa.tasks.find(task => task.id === 'a').priority === 'high');
      await page.waitForFunction(() => window.qa.tasks.find(task => task.id === 'a').priority === 'low'); checks++;
      await page.mouse.move(0, 0);
      await page.locator('[data-sonner-toast]').waitFor({ state: 'detached' });
      if (width < 768) {
        await page.getByRole('button', { name: 'More details for Open Action', exact: true }).click();
      }
      await page.getByRole('combobox', { name: 'Region for Open Action', exact: true }).click();
      await page.getByRole('option', { name: 'Europe', exact: true }).click();
      await page.waitForTimeout(300);
      if (width === 375) {
        const region = page.getByRole('combobox', { name: 'Region for Open Action', exact: true });
        failProperty = true;
        await region.click(); await page.getByRole('option', { name: 'Unassigned', exact: true }).click();
        await page.waitForTimeout(350);
        assert.match(await region.textContent(), /Europe/, 'failed property edit rolls back under StrictMode');
        await page.mouse.move(0, 0); await page.locator('[data-sonner-toast]').waitFor({ state: 'detached' });
        readDelay = 400;
        const read = page.waitForRequest(request => request.url().includes('/api/projects/'));
        await page.evaluate(() => window.dispatchEvent(new Event('focus'))); await read;
        await region.click(); await page.getByRole('option', { name: 'Unassigned', exact: true }).click();
        await page.waitForTimeout(700);
        assert.match(await region.textContent(), /Unassigned/, 'stale property GET cannot overwrite a newer edit');
        readDelay = 0;
        await region.click(); await page.getByRole('option', { name: 'Europe', exact: true }).click();
        await page.waitForTimeout(300); checks += 2;
      }
      await page.getByRole('button', { name: 'Open Action', exact: true }).click();
      assert.equal(await page.getByTestId('context-status').textContent(), 'open');
      await page.getByRole('button', { name: 'Close Action', exact: true }).click(); checks++;
      await priority.focus(); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Escape');
      assert.equal(await priority.evaluate(element => document.activeElement === element), true); checks++;

      // Real List grid: preserve scope/filter/sort, inline editing and permission boundaries.
      if (width < 768) await page.getByRole('button', { name: 'Filters', exact: true }).click();
      const stageFilter = page.getByRole('combobox', { name: 'Filter by stage', exact: true });
      await stageFilter.click();
      await page.getByRole('option', { name: 'Yapılacaklar', exact: true }).click();
      const cardToggle = page.getByRole('button', { name: 'Card view', exact: true });
      const tableToggle = page.getByRole('button', { name: 'Table view', exact: true });
      await cardToggle.click();
      const grid = page.locator('[data-list-grid]');
      await grid.waitFor();
      const cards = grid.locator('[data-list-card]');
      assert.equal(await cards.count(), 9, 'Selected stage must contain only its nine Actions');
      assert.equal(await cardToggle.getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator('table').count(), 0, 'Do not mount two copies of the same Actions');
      await noOverflow('List grid with very long title');
      const xPositions = await cards.evaluateAll(nodes => [...new Set(nodes.map(node => Math.round(node.getBoundingClientRect().left)))]);
      assert.ok(xPositions.length >= (width >= 768 ? 2 : 1), 'Cards use available width rather than one desktop column');
      assert.equal(await page.evaluate(() => localStorage.getItem('axiom:operational-table:org:user:team:p1:layout')), 'grid');
      const blockedCard = grid.locator('[data-list-card="dense6"]');
      await blockedCard.locator('[data-dependency-blocked]').waitFor();
      assert.equal(await blockedCard.getByRole('checkbox').isDisabled(), true);
      await blockedCard.getByRole('combobox', { name: 'Stage for Dense Action 6', exact: true }).click();
      assert.equal(await page.getByRole('option', { name: 'Kabul edildi', exact: true }).getAttribute('aria-disabled'), 'true');
      await page.keyboard.press('Escape');
      const search = page.getByRole('textbox', { name: 'Search actions and property values' });
      await search.fill('Dense Action 2');
      assert.equal(await cards.count(), 1);
      assert.equal(await cards.first().getAttribute('data-list-card'), 'dense2');
      await tableToggle.click();
      assert.equal(await page.locator('tbody tr').count(), 1, 'Table must preserve grid filter and search');
      await cardToggle.click();
      assert.equal(await cards.count(), 1);
      await search.fill('');
      const openCard = grid.locator('[data-list-card="a"]');
      const gridPriority = openCard.getByRole('combobox', { name: 'Priority for Open Action', exact: true });
      await gridPriority.click();
      await page.getByRole('option', { name: 'High', exact: true }).click();
      await page.waitForFunction(() => window.qa.tasks.find(task => task.id === 'a').priority === 'high');
      await gridPriority.click();
      await page.getByRole('option', { name: 'Low', exact: true }).click();
      await page.waitForFunction(() => window.qa.tasks.find(task => task.id === 'a').priority === 'low');
      await page.evaluate(() => window.qa.setViewer(true));
      await gridPriority.waitFor();
      assert.equal(await gridPriority.isDisabled(), true);
      assert.equal(await openCard.getByRole('checkbox').isDisabled(), true);
      await openCard.getByRole('button', { name: 'Open Action', exact: true }).click();
      await page.getByRole('button', { name: 'Close Action', exact: true }).click();
      await page.evaluate(() => window.qa.setViewer(false));
      await page.screenshot({ path: path.join(output, 'board-list-grid-' + width + '.png'), fullPage: true });
      await stageFilter.click(); await page.getByRole('option', { name: 'All stages', exact: true }).click();
      await tableToggle.click();
      assert.equal(await page.evaluate(() => localStorage.getItem('axiom:operational-table:org:user:team:p1:layout')), 'table');
      checks += 17;
      await page.getByRole('button', { name: 'Board fixture' }).click();
      try {
        await page.getByRole('button', { name: 'Move or edit Open Action', exact: true }).waitFor({ timeout: 12000 });
      } catch (error) {
        console.error('Board failed to render expected Action menu:', errors);
        const firstScriptLocation = errors.join('\n').match(/app\.js:(\d+):(\d+)/);
        if (firstScriptLocation) {
          const lineNo = Number(firstScriptLocation[1]);
          const bundled = fs.readFileSync(path.join(output, 'app.js'), 'utf8').split('\n');
          const nearby = bundled.slice(Math.max(0, lineNo - 10), lineNo + 9)
            .map((line, index) => String(lineNo - 9 + index) + ': ' + line.slice(0, 240)).join('\n');
          console.error('Bundled JS at first failure:', nearby);
        }
        console.error('Board DOM text:', (await page.locator('body').innerText()).slice(0, 3500));
        console.error('Board HTML excerpt:', (await page.locator('#root').innerHTML()).slice(0, 3000));
        await page.screenshot({ path: path.join(output, `board-failure-${width}.png`), fullPage: true });
        throw error;
      }
      await page.getByRole('heading', { name: 'SmartSafe AI', exact: true }).waitFor();
      // Process button hover must preserve text contrast on dark surfaces.
      // The shared outline variant normally switches foreground to accent-foreground,
      // which is nearly black in dark mode and hides text on the custom dark background.
      for (const label of ['Active process / project', 'Create a new process']) {
        const button = page.getByRole('button', { name: label, exact: true });
        await button.waitFor({ state: 'visible' });
        const initialColor = await button.evaluate(element => getComputedStyle(element).color);
        await button.hover();
        await page.waitForTimeout(80);
        const hoverColor = await button.evaluate(element => getComputedStyle(element).color);
        assert.equal(hoverColor, initialColor, `${width}px: ${label} must not darken its label on hover`);
        checks++;
      }
      const workspaceHeaderHeight = await page.locator('main header').first().evaluate(element => element.getBoundingClientRect().height);
      assert.ok(workspaceHeaderHeight <= (width < 768 ? 310 : width < 1024 ? 240 : 190),
        `${width}px: compact Board header unexpectedly tall (${workspaceHeaderHeight}px)`);
      checks++;
      if (width === 768) {
        const controlGroups = page.locator('#board-controls > div');
        assert.equal(await controlGroups.count(), 2, 'Tablet toolbar must have two control groups');
        const groupControls = await controlGroups.nth(0).boundingBox();
        const stageControls = await controlGroups.nth(1).boundingBox();
        assert.ok(groupControls && stageControls && stageControls.y >= groupControls.y + groupControls.height - 1,
          'Tablet stage filters must be below grouping controls, never under an intercepting button');
        checks += 2;
      }
      const premiumCard = page.locator('[data-board-action-card="a"]');
      await premiumCard.waitFor();
      const cardStyle = await premiumCard.evaluate(element => {
        const computed = getComputedStyle(element);
        return { radius: parseFloat(computed.borderTopLeftRadius), padding: computed.paddingTop,
          background: computed.backgroundColor, minHeight: parseFloat(computed.minHeight) };
      });
      assert.ok(cardStyle.radius >= 14, 'Action cards must retain premium rounded surfaces');
      assert.ok(cardStyle.minHeight >= 140, 'Action cards must keep a stable reading rhythm');
      assert.equal(cardStyle.padding, '0px', 'Card content owns its inner spacing');
      if (width >= 768) {
        const stage = page.locator('section[aria-label^="Yapılacaklar:"]').first();
        await stage.waitFor();
        assert.ok((await stage.boundingBox()).width >= 260, 'Responsive stage width must remain readable');
        assert.ok(await stage.getByText('Stage 01', { exact: true }).count());
      }
      checks += 5;
      await noOverflow('Board');
      if (width === 375) {
        await page.getByRole('button', { name: 'Active process / project' }).click();
        const taskFlowDown = page.getByRole('button', { name: 'Move SmartSafe AI down', exact: true });
        await taskFlowDown.click();
        assert.deepEqual(savedProcessOrder, ['p2', 'p1']);
        await page.getByRole('button', { name: 'Other Process', exact: true }).click();
        await page.getByRole('button', { name: 'Other Process Action', exact: true }).waitFor();
        await page.getByRole('button', { name: 'Active process / project' }).click();
        assert.equal(await page.getByRole('button', { name: 'Move Other Process up', exact: true }).isDisabled(), true);
        await page.keyboard.press('Escape');
        await page.getByRole('button', { name: 'Active process / project' }).click();
        await page.getByRole('button', { name: 'SmartSafe AI', exact: true }).click();
        checks += 3;
      }
      if (width === 430) {
        await page.getByRole('button', { name: 'Active process / project' }).click();
        const handle = page.getByRole('button', { name: 'Reorder SmartSafe AI', exact: true });
        const processListBounds = await page.getByLabel('Processes', { exact: true }).boundingBox();
        const handleBounds = await handle.boundingBox();
        assert.ok(processListBounds && handleBounds);
        await page.mouse.move(handleBounds.x + handleBounds.width / 2, handleBounds.y + handleBounds.height / 2);
        await page.mouse.down();
        await page.mouse.move(handleBounds.x + handleBounds.width / 2, handleBounds.y + handleBounds.height / 2 + 8, { steps: 4 });
        const dragClone = page.locator('body > [data-rfd-draggable-id="p1"]');
        await dragClone.waitFor();
        const cloneBounds = await dragClone.boundingBox();
        assert.ok(cloneBounds && cloneBounds.x >= processListBounds.x - 4 && cloneBounds.x + cloneBounds.width <= processListBounds.x + processListBounds.width + 4,
          'drag preview stays aligned with the Process dropdown');
        await page.keyboard.press('Escape');
        await page.mouse.up();
        checks++;
        await handle.focus();
        await page.keyboard.press('Space');
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('Space');
        for (let attempt = 0; attempt < 50 && savedProcessOrder[0] !== 'p2'; attempt++)
          await new Promise(resolve => setTimeout(resolve, 10));
        assert.deepEqual(savedProcessOrder, ['p2', 'p1']);
        await page.keyboard.press('Escape');
        checks++;
      }
      if (width < 768) {
        await page.getByRole('combobox', { name: 'Active board group' }).click();
        await page.getByRole('option', { name: 'Empty group (0)', exact: true }).click();
        await page.getByText('Nothing here yet', { exact: true }).waitFor();
        await page.getByRole('combobox', { name: 'Active board group' }).click();
        await page.getByRole('option', { name: /Yapılacaklar/ }).click(); checks++;
      }
      await page.getByRole('button', { name: 'Move or edit Open Action', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Kabul edildi', exact: true }).click();
      await page.waitForFunction(() => window.qa.tasks.find(task => task.id === 'a').status === 'closed');
      await page.waitForTimeout(200);
      if (width < 768) await page.getByRole('button', { name: 'Group by Stage', exact: true }).click();
      await page.getByRole('combobox', { name: 'Group board by', exact: true }).click();
      await page.getByRole('option', { name: 'Region', exact: true }).click();
      await page.getByRole('button', { name: 'Open Action', exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.qa.tasks.find(task => task.id === 'a').status), 'closed');
      await noOverflow('property Board');
      await page.getByRole('combobox', { name: 'Group board by', exact: true }).click();
      await page.getByRole('option', { name: 'Stage', exact: true }).click(); checks++;
      if (width >= 768) {
        const dragHandle = page.locator('[data-rfd-drag-handle-draggable-id="dense0"]');
        await dragHandle.focus(); await page.keyboard.press('Space'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Space');
        await page.waitForTimeout(250);
        assert.equal(await page.evaluate(() => window.qa.tasks.find(task => task.id === 'dense0').status), 'open'); checks++;
      }
      // Check the rendered positions after keyboard DnD instead of trusting a
      // fixed animation delay: overlapping Action cards must never be
      // accepted as a stable desktop Board state.
      if (width >= 768) {
        await page.waitForFunction(() => {
          const stage = document.querySelector('section[aria-label^="Yapılacaklar:"]');
          const cards = [...(stage?.querySelectorAll('[data-board-action-card]') ?? [])];
          return cards.length >= 2 && cards.every((card, index) => {
            if (index === 0) return true;
            const previous = cards[index - 1].getBoundingClientRect();
            const current = card.getBoundingClientRect();
            return current.top >= previous.bottom - 2;
          });
        }, null, { timeout: 10000 });
        checks++;
      }
      // Capture the populated workspace, not just the single-card fallback Process.
      // Radix Select/Popover exit animations must finish before visual snapshots.
      await page.getByRole('option', { name: 'Stage', exact: true }).waitFor({ state: 'hidden' });
      await page.getByText('Switch workspace', { exact: true }).waitFor({ state: 'hidden' });
      await page.screenshot({ path: path.join(output, `board-workspace-${width}.png`), fullPage: true });
      if (width < 768) {
        await page.getByRole('combobox', { name: 'Filter by stage', exact: true }).click();
        await page.getByRole('option', { name: 'İşimiz Bitti', exact: true }).click();
      } else await page.getByRole('button', { name: 'İşimiz Bitti', exact: true }).click();
      await page.getByRole('button', { name: 'Active process / project' }).click();
      await page.getByRole('button', { name: 'Other Process', exact: true }).click();
      await page.getByRole('button', { name: 'Other Process Action', exact: true }).waitFor(); checks++;
      await page.getByText('Switch workspace', { exact: true }).waitFor({ state: 'hidden' });
      assert.equal(await page.getByRole('button', { name: 'Active process / project' }).getAttribute('aria-expanded'), 'false',
        `${width}px: Process switcher must close after selecting a Process`); checks++;
      await page.screenshot({ path: path.join(output, `board-other-${width}.png`), fullPage: true });
      await page.getByRole('button', { name: 'Table fixture' }).click();
      assert.equal(await page.getByRole('checkbox', { name: 'No terminal stage configured for Other Process Action', exact: true }).isDisabled(), true); checks++;
      await page.getByRole('button', { name: 'Board fixture' }).click();
      await page.getByRole('button', { name: 'Active process / project' }).click();
      await page.getByRole('button', { name: 'SmartSafe AI', exact: true }).click();
      await page.getByRole('button', { name: 'Table fixture' }).click();
      assert.equal(await page.getByRole('checkbox', { name: 'Mark Open Action open', exact: true }).isChecked(), true); checks++;
      if (width === 375) {
        failNext = true;
        const result = await page.evaluate(async () => Promise.all([
          window.qa.edit('a', { status: 'open' }), window.qa.edit('a', { priority: 'urgent' }),
        ]));
        assert.deepEqual(result, [false, true]);
        assert.equal(await page.evaluate(() => window.qa.tasks.find(task => task.id === 'a').status), 'closed');
        assert.equal(await page.evaluate(() => window.qa.tasks.find(task => task.id === 'a').priority), 'urgent'); checks += 3;
      }
      await page.evaluate(() => window.qa.setRecurring());
      assert.equal(await page.getByRole('checkbox', { name: 'Complete occurrences of Open Action in Planner', exact: true }).isDisabled(), true); checks++;
      await page.evaluate(() => window.qa.setViewer(true));
      await page.waitForTimeout(50);
      assert.equal(await priority.isDisabled(), true); checks++;
      await noOverflow('read-only Table');
      await page.screenshot({ path: path.join(output, `table-${width}.png`), fullPage: true });
      if (width === 1440 && !process.argv.includes('--board-only')) {
        // Separate Planner integration exercise: excluded only from Board-only CI.
        // Original combined Board + Planner coverage remains available without --board-only.
        // Real Planner component: Process Done changes, while every task stays unchanged.
        await page.evaluate(() => window.qa.setViewer(false));
        let done = false;
        let holdNextToday = false;
        let releaseOld;
        const makeItem = date => ({
          id: `s:${date}`, source: { sourceType: 'action', taskId: 'dense0' }, scheduleId: 's',
          scheduleDate: date, occurrenceDate: date, effectiveDate: date, state: done ? 'completed' : 'pending',
          completedAt: null, organizationId: 'org', teamId: 'team', taskId: 'dense0', taskTitle: 'Dense Action 0',
          checklistItemId: null, checklistItemText: null, projectId: 'p1', projectName: 'SmartSafe AI', assigneeId: null,
          scheduleTime: null, timeZone: null, isRecurring: false, recurrenceFrequency: null,
          recurrenceInterval: 1, recurrenceWeekdays: [], endsOn: null, reminderRules: [], missedCount: 0,
        });
        await page.route('**/api/planner/today?*', async route => {
          const date = new URL(route.request().url()).searchParams.get('date');
          const item = makeItem(date);
          const data = { date, overdue: [], today: done ? [] : [item], completedToday: done ? [item] : [] };
          if (holdNextToday) {
            holdNextToday = false;
            await new Promise(resolve => { releaseOld = resolve; });
          }
          await route.fulfill({ json: { success: true, data } });
        });
        await page.route('**/api/planner/upcoming?*', route => {
          const date = new URL(route.request().url()).searchParams.get('startDate');
          return route.fulfill({ json: { success: true, data: { startDate: date, endDate: date, groups: [{ date, items: [makeItem(date)] }] } } });
        });
        await page.evaluate(() => window.qa.setSurface('planner'));
        await page.getByRole('checkbox', { name: 'Complete Dense Action 0', exact: true }).waitFor();
        const checklistItem = (itemDate, checklistItemId, text) => ({
          ...makeItem(itemDate), id: `s:${itemDate}:${checklistItemId}`,
          source: { sourceType: 'checklist_item', taskId: 'dense0', checklistItemId },
          checklistItemId, checklistItemText: text,
        });
        taskWriteDelay = 900;
        const checklistTodayRoute = route => {
          const currentDate = new URL(route.request().url()).searchParams.get('date');
          return route.fulfill({ json: { success: true, data: {
            date: currentDate, overdue: [], completedToday: [], today: [
              checklistItem(currentDate, 'check-a', 'Checklist A'), checklistItem(currentDate, 'check-b', 'Checklist B'),
            ],
          } } });
        };
        await page.route('**/api/planner/today?*', checklistTodayRoute);
        await page.evaluate(() => window.dispatchEvent(new Event('axiom:schedule-changed')));
        const firstChecklist = page.getByRole('checkbox', { name: 'Complete Checklist A', exact: true });
        const secondChecklist = page.getByRole('checkbox', { name: 'Complete Checklist B', exact: true });
        await firstChecklist.waitFor();
        await firstChecklist.click();
        assert.equal(await secondChecklist.isDisabled(), false);
        await secondChecklist.click();
        assert.equal(await page.getByRole('checkbox', { name: 'Mark Checklist A incomplete', exact: true }).isChecked(), true);
        assert.equal(await page.getByRole('checkbox', { name: 'Mark Checklist B incomplete', exact: true }).isChecked(), true);
        checks += 3;
        await page.waitForTimeout(1900);
        await page.unroute('**/api/planner/today?*', checklistTodayRoute);
        taskWriteDelay = 120;
        await page.evaluate(() => window.dispatchEvent(new Event('axiom:schedule-changed')));
        await page.getByRole('checkbox', { name: 'Complete Dense Action 0', exact: true }).waitFor();
        const snapshot = await page.evaluate(() => JSON.stringify(window.qa.tasks));
        done = true; await page.evaluate(() => window.qa.setDone(true));
        await page.getByRole('checkbox', { name: 'Mark Dense Action 0 incomplete', exact: true }).waitFor(); checks++;
        await page.getByRole('tab', { name: 'upcoming', exact: true }).click();
        await page.getByRole('checkbox', { name: 'Mark Dense Action 0 incomplete', exact: true }).waitFor();
        done = false; await page.evaluate(() => window.qa.setDone(false));
        await page.getByRole('checkbox', { name: 'Complete Dense Action 0', exact: true }).waitFor(); checks++;
        holdNextToday = true;
        await page.evaluate(() => window.dispatchEvent(new Event('axiom:occurrence-changed')));
        while (!releaseOld) await new Promise(resolve => setTimeout(resolve, 10));
        done = true; await page.evaluate(() => window.qa.setDone(true));
        await page.getByRole('checkbox', { name: 'Mark Dense Action 0 incomplete', exact: true }).waitFor();
        releaseOld(); await page.waitForTimeout(150);
        await page.getByRole('tab', { name: 'today', exact: true }).click();
        await page.getByRole('checkbox', { name: 'Mark Dense Action 0 incomplete', exact: true }).waitFor(); checks++;
        assert.equal(await page.evaluate(() => JSON.stringify(window.qa.tasks)), snapshot); checks++;
        await page.getByRole('button', { name: 'Table fixture', exact: true }).click();
        assert.equal(await page.getByRole('checkbox', { name: 'Mark Dense Action 0 open', exact: true }).isChecked(), true); checks++;
        console.log('Done configuration: Today/Upcoming reclassification, stale GET rejection, Table synchronization and unchanged task state passed');
      }
      console.log(`${width}px: Table/Board, lifecycle, explicit move, rollback, metadata, navigation and permissions passed`);
      await page.close();
    }
    assert.deepEqual(errors, []);
    console.log(`${checks} browser assertions passed. Screenshots: ${output}`);
  } finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
