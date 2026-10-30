"""Exercise real SDK targets; guard against silently lost edits, images and placements."""
import argparse
import asyncio
import struct
import zlib
import json
import time
from pathlib import Path
from playwright.async_api import async_playwright

PROBE = 'window.__PC_PANEL_DEV__'
A = json.dumps(['dev-room', 'table-a'], separators=(',', ':'))
B = json.dumps(['dev-room', 'table-b'], separators=(',', ':'))

async def snapshot(page):
    return await page.evaluate(f'{PROBE}.snapshot()')

async def dataset(page, table=A):
    library = (await snapshot(page))['library']
    return library['datasets'][library['selectedByTable'][table]]

async def ready(page):
    await page.wait_for_function(f'{PROBE}?.targets().some(t => t.id.endsWith(":pc-add") && t.enabled)', timeout=60000)

async def click(page, action):
    await page.wait_for_function('(id) => window.__PC_PANEL_DEV__?.targets().some(t => t.id === id && t.enabled && t.visible)', arg=action)
    target = await page.evaluate('(id) => window.__PC_PANEL_DEV__.targets().find(t => t.id === id)', action)
    await page.mouse.click(target['x'], target['y'])
    await page.wait_for_timeout(100)

async def text(page, action, value):
    await click(page, action)
    await page.get_by_role('textbox', name='入力', exact=True).fill(value)
    await page.get_by_role('button', name='確定', exact=True).click()
    await page.wait_for_timeout(100)

async def wait_dataset(page, expression, table=A):
    await page.wait_for_function('([table, expression]) => { const l = window.__PC_PANEL_DEV__.snapshot().library; const d = l.datasets[l.selectedByTable[table]]; return Function("d", "return " + expression)(d); }', arg=[table, expression])

async def save(page, table=A):
    await click(page, table + ':panel:save')
    await page.wait_for_function(f'{PROBE}.snapshot().texts.filter(t => t === "保存済み").length === 2', timeout=30000)

async def run(base, out):
    out.mkdir(parents=True, exist_ok=True)
    started = time.monotonic()
    errors = []
    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True, args=['--no-sandbox', '--use-angle=swiftshader'])
        context = await browser.new_context(viewport={'width': 2000, 'height': 1250})
        alice, bob = await context.new_page(), await context.new_page()
        for page in [alice,bob]:
            page.on('pageerror', lambda error: errors.append(str(error)))
        world = 'check-' + str(time.time_ns())
        url = f'{base}/instance/dev-room?world={world}'
        try:
            await alice.goto(url + '&user=alice'); await ready(alice)
            await bob.goto(url + '&user=bob'); await ready(bob)
            first = await dataset(alice); pc = first['pcs'][0]['id']; field = first['fields'][0]['id']
            prefix = f'{A}:pc:{pc}:'
            await text(alice, A + ':panel:dataset-rename', '冒険者たち')
            await text(alice, prefix + 'plName', '山田 Alice')
            await text(alice, prefix + 'pcName', '星野アオイ')
            await text(alice, prefix + 'value:' + field, '-3')
            await text(alice, prefix + 'value:' + field, '1.5')
            assert (await dataset(alice))['pcs'][0]['values'][field] == -3
            await wait_dataset(bob, 'd.pcs[0].values[' + json.dumps(field) + '] === -3')
            await asyncio.gather(click(alice, prefix + 'plus:' + field), click(bob, prefix + 'plus:' + field))
            await wait_dataset(alice, 'd.pcs[0].values[' + json.dumps(field) + '] === -1')
            await wait_dataset(bob, 'd.pcs[0].values[' + json.dumps(field) + '] === -1')
            print('PASS names, signed input, two-participant simultaneous increment', flush=True)
            await click(alice, A + ':panel:pc-add'); await click(alice, A + ':panel:pc-add')
            d = await dataset(alice); p2,p3 = d['pcs'][1]['id'],d['pcs'][2]['id']
            await text(alice, f'{A}:pc:{p2}:pcName', '旅人ベータ')
            await text(alice, f'{A}:pc:{p2}:value:{field}', '9')
            await text(alice, f'{A}:pc:{p3}:value:{field}', '9')
            await text(alice, prefix + 'field:' + field, '行動順')
            await click(alice, A + ':panel:sort')
            assert (await dataset(alice))['order'] == [p2,p3,pc]
            await click(alice, A + ':panel:field-add')
            d = await dataset(alice); new_field = d['fields'][-1]['id']
            await text(alice, f'{A}:pc:{p2}:field:{new_field}', '幸運')
            await wait_dataset(bob, 'd.fields.at(-1).label === "幸運" && d.pcs.every(p => p.values[' + json.dumps(new_field) + '] === 0)')
            assert len((await dataset(alice,B))['fields']) == len(first['fields'])
            await click(alice, A + ':panel:field-remove'); await alice.get_by_role('button',name='確認する',exact=True).click()
            await wait_dataset(alice, 'd.fields.length === ' + str(len(first['fields'])))
            print('PASS shared rows, confirmed removal, stable sort, table isolation', flush=True)
            # Real PNG alpha bytes pass through file input, upload callback, IDB and URL fetch.
            width,height=192,320
            pixels=b''.join(b'\x00'+b''.join(bytes((64,184,220,255 if 30 < x < 162 and 20 < y < 300 else 0)) for x in range(width)) for y in range(height))
            def chunk(kind,data): return struct.pack('>I',len(data))+kind+data+struct.pack('>I',zlib.crc32(kind+data))
            image_bytes=b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',width,height,8,6,0,0,0))+chunk(b'IDAT',zlib.compress(pixels))+chunk(b'IEND',b'')
            await click(alice,prefix+'image'); await alice.get_by_label('画像',exact=True).set_input_files({'name':'character.png','mimeType':'image/png','buffer':image_bytes})
            await wait_dataset(alice, 'd.pcs.find(p => p.id === '+json.dumps(pc)+').image !== null')
            image_url=(await dataset(alice))['pcs'][0]['image']['url']
            actual=await alice.evaluate('async url => Array.from(new Uint8Array(await (await fetch(url)).arrayBuffer()))',image_url)
            assert bytes(actual)==image_bytes
            for target_pc,mime in [(p2,'image/jpeg'),(p3,'image/webp')]:
                encoded=await alice.evaluate("""async ([url,mime]) => { const bitmap=await createImageBitmap(await (await fetch(url)).blob()); const canvas=document.createElement('canvas'); canvas.width=bitmap.width; canvas.height=bitmap.height; canvas.getContext('2d').drawImage(bitmap,0,0); const blob=await new Promise(resolve=>canvas.toBlob(resolve,mime)); bitmap.close(); return Array.from(new Uint8Array(await blob.arrayBuffer())); }""",[image_url,mime])
                await click(alice,f'{A}:pc:{target_pc}:image')
                await alice.get_by_label('画像',exact=True).set_input_files({'name':'character.'+mime.split('/')[1],'mimeType':mime,'buffer':bytes(encoded)})
                await wait_dataset(alice,'d.pcs.find(p=>p.id==='+json.dumps(target_pc)+').image !== null')
            # Invalid replacement must leave the previously registered image intact.
            await click(alice,prefix+'image')
            await alice.get_by_label('画像',exact=True).set_input_files({'name':'broken.png','mimeType':'image/png','buffer':b'not a PNG'})
            await alice.wait_for_function(f'{PROBE}.snapshot().texts.some(t=>t.includes("画像登録に失敗"))')
            assert (await dataset(alice))['pcs'][0]['image']['url']==image_url
            await click(alice,prefix+'pawn-create'); await click(alice,prefix+'pawn-create')
            await wait_dataset(bob,'d.pawns.length === 2')
            await text(alice,prefix+'pcName','星野アオイ改')
            await bob.wait_for_function(f'{PROBE}.snapshot().texts.filter(t => t === "星野アオイ改").length >= 3')
            await alice.wait_for_function('(url) => window.__PC_PANEL_DEV__.snapshot().images.filter(i=>i.url===url).length >= 3',arg=image_url)
            print('PASS real alpha image persistence and linked pawn display',flush=True)
            d=await dataset(alice); pawn=d['pawns'][0]; before=pawn['position']; other=d['pawns'][1]['position']
            grab=await alice.evaluate('(id) => window.__PC_PANEL_DEV__.grabs().find(g=>g.id===id)',f'{A}:pawn:{pawn["id"]}:grab')
            await alice.mouse.move(grab['x'],grab['y']); await alice.mouse.down(); await alice.mouse.move(grab['x']+90,grab['y']-35,steps=10)
            await alice.wait_for_function('(id) => window.__PC_PANEL_DEV__.snapshot().grabbed === id',arg=f'{A}:pawn:{pawn["id"]}:grab')
            await alice.mouse.up(); await wait_dataset(alice,'d.pawns[0].position[0] !== '+str(before[0]))
            assert (await dataset(alice))['pawns'][1]['position']==other
            await alice.screenshot(path=str(out/'task-4-pawns.png'))
            print('PASS actual grab registry drop and independent placement',flush=True)
            # A cancelled real grab must not persist a new position.
            after_drag=(await dataset(alice))['pawns'][0]['position']
            grab=await alice.evaluate('(id) => window.__PC_PANEL_DEV__.grabs().find(g=>g.id===id)',f'{A}:pawn:{pawn["id"]}:grab')
            await alice.mouse.move(grab['x'],grab['y']); await alice.mouse.down(); await alice.mouse.move(grab['x']+50,grab['y'],steps=5)
            await alice.keyboard.press('Escape'); await alice.mouse.up()
            assert (await dataset(alice))['pawns'][0]['position']==after_drag
            await save(alice)
            source=await dataset(alice)
            await click(alice,B+':panel:dataset-list')
            await click(alice,B+':panel:open:'+source['id'])
            await wait_dataset(alice,'d.pcs.length === 3',B)
            copied=await dataset(alice,B)
            assert copied['id'] != source['id'] and copied['pcs'][0]['id'] != source['pcs'][0]['id']
            assert copied['pawns'][0]['position'] != source['pawns'][0]['position']
            await click(alice,B+':panel:dataset-list')
            await text(alice,f'{B}:pc:{copied["pcs"][0]["id"]}:pcName','複製だけ変更')
            assert (await dataset(alice))['pcs'][0]['pcName']=='星野アオイ改'
            await save(alice,B); await save(alice)
            persisted=await alice.evaluate(f'{PROBE}.saved()')
            await bob.close()
            await alice.reload(); await ready(alice)
            await alice.wait_for_function('(url) => window.__PC_PANEL_DEV__.snapshot().images.filter(i=>i.url===url).length >= 6',arg=image_url)
            assert (await dataset(alice)) == persisted['datasets'][persisted['selectedByTable'][A]]
            assert (await dataset(alice,B)) == persisted['datasets'][persisted['selectedByTable'][B]]
            actual=await alice.evaluate('async url => Array.from(new Uint8Array(await (await fetch(url)).arrayBuffer()))',image_url)
            assert bytes(actual)==image_bytes
            await alice.goto(url + '&user=alice&view=overview'); await ready(alice)
            await alice.wait_for_function('(url) => window.__PC_PANEL_DEV__.snapshot().images.filter(i=>i.url===url).length >= 6',arg=image_url)
            await alice.wait_for_timeout(1200)
            await alice.screenshot(path=str(out/'task-4-restored.png'))
            print('PASS independent foreign-table copy, saved JSON and real image reload',flush=True)
            guest=await context.new_page(); await guest.goto(url+'&user=guest&guest=1')
            await guest.wait_for_function(f'{PROBE}?.targets().some(t => t.id.endsWith(":pc-add"))')
            assert not any(t['enabled'] for t in await guest.evaluate(f'{PROBE}.targets()') if t['id'].endswith(':pc-add'))
            await guest.close()
            # Same account in another tab still gets its own operation actor identity.
            same=await context.new_page(); await same.goto(url+'&user=alice&view=overview'); await ready(same)
            await asyncio.gather(click(alice,prefix+'plus:'+field), click(same,prefix+'plus:'+field))
            await wait_dataset(alice,'d.pcs[0].values['+json.dumps(field)+'] === 1')
            await wait_dataset(same,'d.pcs[0].values['+json.dumps(field)+'] === 1')
            await save(alice); await same.close()
            print('PASS same-account separate-tab increment and cancelled grab',flush=True)
            assert not errors, errors
            result={'passed':True,'elapsed_seconds':round(time.monotonic()-started,1),'url':url,'source':source,'copy':copied,'errors':errors}
            (out/'task-4-browser-result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2))
            print('PASS guest read-only; no browser page errors',flush=True)
        except Exception:
            await alice.screenshot(path=str(out/'task-4-failure.png'))
            if await alice.evaluate('!!window.__PC_PANEL_DEV__'):
                (out/'task-4-failure-state.json').write_text(json.dumps(await snapshot(alice),ensure_ascii=False,indent=2))
            print('BROWSER ERRORS',errors,flush=True)
            raise
        finally:
            await browser.close()

if __name__=='__main__':
    parser=argparse.ArgumentParser(); parser.add_argument('--base',default='http://localhost:5173'); parser.add_argument('--output',type=Path,required=True); args=parser.parse_args()
    asyncio.run(run(args.base,args.output))
