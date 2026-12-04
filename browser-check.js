async (page) => {
  const check = (value, message) => { if (!value) throw new Error(message); };
  page.setDefaultTimeout(5000);
  await page.bringToFront();
  await page.setViewportSize({ width:1200, height:1000 });
  await page.goto('http://127.0.0.1:8766/browser-fixture.html');
  const frame = () => page.evaluate(() => Promise.race([
    new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    new Promise((_, reject) => setTimeout(() => reject(new Error('No visible browser frame within 5s')), 5000))
  ]));
  const lines = () => page.locator('svg polyline[data-stroke-id]:not([data-role])').count();
  await page.locator('[data-tool="polyline"]').click();
  for (const [x,y] of [[100,100],[200,120],[300,100]]) await page.mouse.click(x,y);
  await page.keyboard.press('Enter'); await frame();
  check(await lines() === 1, 'native Enter must finalize polyline');
  const host = page.locator('[data-tw-map-sketch="panel"]');
  const expanded = await host.boundingBox();
  await page.locator('.collapse-btn').click(); await frame();
  const collapsed = await host.boundingBox();
  check(collapsed.width < expanded.width && collapsed.height < expanded.height, 'collapse shrinks actual layout');
  await page.keyboard.press('Escape');
  await page.locator('.collapse-btn').click(); await frame();
  await page.locator('[data-tool="freehand"]').click();
  await page.mouse.move(100,200); await page.mouse.down();
  await page.mouse.move(300,200,{steps:20}); await page.mouse.up(); await frame();
  check(await lines() === 2, 'freehand preserved alongside polyline');
  const staticResult = await page.evaluate(async () => {
    const svg = document.querySelector('svg');
    const nodes = [...svg.querySelectorAll('polyline[data-stroke-id]:not([data-role])')];
    fixture.projects = 0;
    for (let i=0;i<100;i++) svg.dispatchEvent(new PointerEvent('pointermove', { clientX:400+i, clientY:300, bubbles:true, pointerId:2 }));
    await new Promise(requestAnimationFrame);
    return { projects:fixture.projects, retained:nodes.every(n => n.isConnected) };
  });
  check(staticResult.projects === 0 && staticResult.retained, 'hover must retain nodes without static projection');
  await page.locator('[data-tool="plan-convert"]').click();
  await page.locator('.plan-erase').check();
  await page.mouse.click(200,200); await frame();
  check(await page.locator('.plan-commit').isEnabled(), 'mock preview must be committable');
  await page.evaluate(() => fixture.tick(99));
  await page.locator('.plan-commit').click();
  await page.evaluate(() => { fixture.tick(98); fixture.resolve({ ok:true }); }); await frame();
  check(await lines() === 1, 'own edit success after a fresh save wrapper must honor erase-original');
  await page.locator('.undo').click(); await frame();
  check(await lines() === 2, 'Undo restores erased original');
  await page.mouse.click(200,200); await frame();
  await page.locator('.plan-commit').click();
  await page.evaluate(() => fixture.expire()); await frame();
  check(await lines() === 2, 'timeout preserves original despite erase option');
  await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
  check(await page.evaluate(() => tw.map.dragPan.enabled), 'Escape after deadline restores map handler');
  await page.locator('[data-tool="plan-convert"]').click();
  await page.mouse.click(200,200); await frame();
  check(await page.locator('.plan-commit').isDisabled(), 'unknown result reserves source');
  const before = await page.locator('.plan-warning').textContent();
  await page.evaluate(() => fixture.resolve({ ok:true })); await frame();
  check(await lines() === 2, 'late success cannot erase original');
  check(await page.locator('.plan-warning').textContent() === before, 'late success cannot overwrite current selection');
  const result = await page.evaluate(() => ({ edits:fixture.edits, drops:fixture.drops, mapEnabled:tw.map.dragPan.enabled, editGame:fixture.editGame }));
  check(result.editGame === 1, 'normal edit is stamped with the observed load generation');
  check(result.edits === 2, 'one normal edit and one unresolved edit, with no duplicates');
  return { polylineEnter:true, freehand:true, collapse:{ expanded, collapsed }, staticResult, deadlineRestoredInput:true, lateSuccessPreserved:true, result };
}
