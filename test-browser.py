"""Real-browser end-to-end test: the display (index.html + app.js) and the owner's phone (remote.html) talk through the real server.js.
Only the 3D library is stubbed (this sandbox cannot reach the CDN); everything else — UI, pairing, relay, commands — is the real code.
Run: python3 test-browser.py   (needs: node, playwright for Python + Chromium)"""
import json, os, re, subprocess, sys, tempfile, time, urllib.request
from playwright.sync_api import sync_playwright, expect

HERE = os.path.dirname(os.path.abspath(__file__)); PORT = 8791; BASE = f'http://127.0.0.1:{PORT}'; DATA = tempfile.mkdtemp(prefix='echo-bt-')
NAMES = "ACESFilmicToneMapping AdditiveBlending AnimationMixer Box3 BoxGeometry BufferAttribute BufferGeometry CapsuleGeometry CircleGeometry Clock Color CylinderGeometry DirectionalLight DoubleSide Euler Group HemisphereLight Mesh MeshBasicMaterial MeshStandardMaterial PerspectiveCamera Points PointsMaterial Quaternion RingGeometry SRGBColorSpace Scene ShaderMaterial SphereGeometry Vector3".split()
STUB_THREE = "const D = new Proxy(function(){}, { get:(t,k)=> k===Symbol.toPrimitive ? (()=>0) : D, apply:()=>D, construct:()=>D, set:()=>true });\nexport class WebGLRenderer { constructor(){ throw new Error('no WebGL in this test'); } }\n" + "\n".join(f"export const {n} = D;" for n in NAMES)
STUB_CLASS = "export class NAME { constructor(){ } }"
results = []; failed = False
def check(name, fn):
    global failed
    try: fn(); results.append(('✔', name)); print('  ✔', name)
    except Exception as e:
        failed = True; results.append(('✘', name)); print('  ✘', name, '\n     ', (str(e).strip().splitlines() or [repr(e)])[0][:300])
        try: print('      [phone]', P.inner_text('#now'), '| disabled:', {i: P.locator('#'+i).is_disabled() for i in ('bPause','bResume','bNext','bPStop')}, '| log:', P.inner_text('#log')[:200].replace('\n',' / '), '| display presTitle:', D.inner_text('#presTitle'), D.inner_text('#presPause'))
        except Exception as e2: print('      (no debug)', str(e2)[:80])

def start_server():
    env = dict(os.environ, PORT=str(PORT), HOST='127.0.0.1', REMOTE_DATA_DIR=DATA, ECHO_ACCESS_TOKEN='', LLM_BASE_URL='http://127.0.0.1:9/v1')
    p = subprocess.Popen(['node', 'server.js'], cwd=HERE, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
    for _ in range(60):
        try: urllib.request.urlopen(BASE + '/api/config', timeout=1); return p
        except Exception: time.sleep(.1)
    raise RuntimeError('server did not start')

def route_cdn(ctx):
    def h(route):
        u = route.request.url
        if u.endswith('three.module.js'): body = STUB_THREE
        elif 'GLTFLoader' in u: body = STUB_CLASS.replace('NAME','GLTFLoader')
        elif 'OrbitControls' in u: body = STUB_CLASS.replace('NAME','OrbitControls')
        else: return route.abort()
        route.fulfill(status=200, content_type='text/javascript', body=body)
    ctx.route('**/cdn.jsdelivr.net/**', h)

server = start_server()
try:
  with sync_playwright() as pw:
    br = pw.chromium.launch()
    dctx = br.new_context(viewport={'width': 420, 'height': 900}); pctx = br.new_context(viewport={'width': 400, 'height': 900})
    route_cdn(dctx)
    dctx.add_init_script("if(!localStorage.getItem('echo.settings')) localStorage.setItem('echo.settings', JSON.stringify({mute:true, autoLock:0}));")
    D = dctx.new_page(); P = pctx.new_page(); errors = []
    D.on('pageerror', lambda e: errors.append('display: ' + str(e))); P.on('pageerror', lambda e: errors.append('phone: ' + str(e)))
    D.goto(BASE + '/#home'); D.wait_for_function('window.__echoBoot === true')

    print('Display app boots with the new code')
    check('app starts, existing screens still switch', lambda: (D.click('#menuBtn'), D.click('#drawer [data-go=stage]'), expect(D.locator('#s-stage')).to_have_class(re.compile('active')), D.click('#menuBtn'), D.click('#drawer [data-go=docs]'), expect(D.locator('#s-docs')).to_have_class(re.compile('active'))))

    print('Owner authentication')
    D.evaluate("location.hash='#security'"); D.click('#menuBtn'); D.click('#drawer [data-go=remote]')
    def pair_requires_setup():
        D.check('#remoteOn'); expect(D.locator('#remoteStatus')).to_contain_text('Connected', timeout=8000); D.click('#pairBtn')
        expect(D.locator('#toast')).to_contain_text('set a password or enable biometrics'); expect(D.locator('#pairBox')).to_be_hidden()
    check('without a password/biometrics, pairing is refused (no owner auth available)', pair_requires_setup)
    D.click('#menuBtn'); D.click('#drawer [data-go=security]'); D.fill('#pinNew', 'secret123'); D.click('#pinSet'); expect(D.locator('#pinState')).to_contain_text('on')
    D.click('#menuBtn'); D.click('#drawer [data-go=remote]')
    def wrong_pw():
        D.click('#pairBtn'); expect(D.locator('#lock')).to_be_visible(); D.fill('#pinIn', 'nope'); D.click('#pinGo'); expect(D.locator('#lockMsg')).to_contain_text('Wrong password'); D.click('#lockCancel'); expect(D.locator('#pairBox')).to_be_hidden()
    check('wrong owner password → no code is generated', wrong_pw)
    def right_pw():
        D.click('#pairBtn'); D.fill('#pinIn', 'secret123'); D.click('#pinGo'); expect(D.locator('#pairBox')).to_be_visible(); expect(D.locator('#pairCode')).to_have_text(re.compile(r'^\d{3} \d{3}$')); expect(D.locator('#pairLeft')).to_contain_text('works once')
    check('correct owner password → six-digit code with countdown', right_pw)
    code1 = D.inner_text('#pairCode').replace(' ', '')

    print('Pairing the phone')
    P.goto(BASE + '/remote.html'); expect(P.locator('#pairView')).to_be_visible()
    def bad_code():
        P.fill('#code', '000000' if code1 != '000000' else '111111'); P.click('#pairBtn'); expect(P.locator('#pairMsg')).to_contain_text('wrong or has expired')
    check('wrong code is rejected on the phone', bad_code)
    def good_code():
        P.fill('#devName', 'Test Pixel'); P.fill('#code', code1); P.click('#pairBtn'); expect(P.locator('#ctlView')).to_be_visible(); expect(P.locator('#pRelay')).to_have_text('Relay connected', timeout=8000); expect(P.locator('#pDisp')).to_have_text('Display online', timeout=8000)
    check('right code pairs; phone shows relay connected + display online', good_code)
    check('display shows the new device and hides the used code', lambda: (expect(D.locator('#devList')).to_contain_text('Test Pixel'), expect(D.locator('#devList')).to_contain_text('online'), expect(D.locator('#pairBox')).to_be_hidden()))
    def reuse():
        P2 = pctx.new_page(); P2.goto(BASE + '/remote.html'); P2.evaluate("localStorage.clear()"); P2.reload(); P2.fill('#code', code1); P2.click('#pairBtn'); expect(P2.locator('#pairMsg')).to_contain_text('wrong or has expired'); P2.close()
    check('the same code cannot be used a second time', reuse)

    print('Remote control of the display')
    def upload():
        D.click('#menuBtn'); D.click('#drawer [data-go=docs]'); paras = [('Slide topic %d. ' % i) + ('Detailed explanation sentence about the product. ' * 10) for i in range(1, 5)]
        D.set_input_files('#docIn', {'name': 'brief.txt', 'mimeType': 'text/plain', 'buffer': '\n\n'.join(paras).encode()}); expect(D.locator('#docList')).to_contain_text('brief.txt'); D.click('#menuBtn'); D.click('#drawer [data-go=stage]')
    upload(); expect(P.locator('#docSel')).to_contain_text('brief.txt', timeout=5000)
    LONG = 'This is a deliberately long sentence so that the avatar keeps talking for a while. ' * 3
    def speak():
        P.fill('#speakTxt', LONG); P.click('#bSpeak'); expect(P.locator('#log')).to_contain_text('✔ Speaking'); expect(D.locator('#caption')).to_contain_text('deliberately long sentence'); expect(P.locator('#pState')).to_have_text('Speaking', timeout=4000)
    check('Make ECHO speak: display shows/speaks the text; phone sees "Speaking"', speak)
    def interrupt():
        t0 = time.time(); P.click('#bInterrupt'); expect(P.locator('#log')).to_contain_text('✔ Interrupted speech'); dt = time.time() - t0; expect(P.locator('#pState')).to_have_text('Idle', timeout=4000)
        assert dt < 2.0, f'interrupt took {dt:.2f}s'; assert D.evaluate("document.body.dataset.state") == 'idle'
    check('INTERRUPT stops the speech on the display immediately', interrupt)
    def mode():
        P.click('#bLive'); expect(D.locator('#modeChip')).to_have_text('LIVE HUMAN'); expect(P.locator('#pMode')).to_have_text('Live presence', timeout=3000)
        P.click('#bInstr'); P.fill('#instrTxt', 'what is 6*7'); P.click('#bInstr'); expect(P.locator('#log')).to_contain_text('Sent to AI —'); expect(P.locator('#log')).to_contain_text('AI Digital Presence')
        P.click('#bAI'); expect(D.locator('#modeChip')).to_have_text('AI PRESENCE'); expect(D.locator('#aiBanner')).to_contain_text('not'); expect(P.locator('#pMode')).to_have_text('AI presence', timeout=3000)
    check('switch AI ↔ Live; the AI-presence banner follows; instructions refused in Live mode', mode)
    def instruct():
        P.fill('#instrTxt', 'what is 6*7'); P.click('#bInstr'); expect(P.locator('#log')).to_contain_text('✔ Sent to AI'); D.evaluate("document.querySelector('[data-go=chat]').click()"); expect(D.locator('#chatLog')).to_contain_text('6*7 = 42', timeout=5000); D.evaluate("document.querySelector('#tabs [data-go=stage]').click()")
    check('Send an instruction: the existing AI brain answers on the display', instruct)
    def present():
        P.select_option('#docSel', index=0); P.click('#bPresent'); expect(P.locator('#log')).to_contain_text('✔ Started presentation'); expect(D.locator('#presBar')).to_be_visible(); expect(D.locator('#presTitle')).to_contain_text('(1/4)'); expect(P.locator('#now')).to_contain_text('brief.txt', timeout=3000)
        P.click('#bNext'); expect(D.locator('#presTitle')).to_contain_text('(2/4)', timeout=4000); P.click('#bNext'); expect(D.locator('#presTitle')).to_contain_text('(3/4)', timeout=4000); P.click('#bPrev'); expect(D.locator('#presTitle')).to_contain_text('(2/4)', timeout=4000)
    check('Presentation: start, next, next, previous move the display\'s slides', present)
    def pause_resume():
        P.click('#bPause'); expect(D.locator('#presPause')).to_have_text('▶ Resume', timeout=4000); expect(P.locator('#now')).to_contain_text('paused', timeout=3000)
        P.click('#bNext'); expect(D.locator('#presTitle')).to_contain_text('(3/4)', timeout=4000); expect(D.locator('#presPause')).to_have_text('▶ Resume', timeout=2000); expect(P.locator('#now')).to_contain_text('paused', timeout=3000)
        P.click('#bResume'); expect(P.locator('#now')).not_to_contain_text('paused', timeout=4000); expect(D.locator('#presPause')).to_have_text('⏸ Pause', timeout=3000)
    check('Pause / resume (and next while paused)', pause_resume)
    check('End presentation', lambda: (P.click('#bPStop'), expect(D.locator('#presBar')).to_be_hidden(timeout=4000), expect(P.locator('#now')).to_have_text('No presentation running.', timeout=4000)))
    def stopstart():
        P.click('#bStop'); expect(D.locator('#disc')).to_be_visible(); expect(P.locator('#pPower')).to_have_text('ECHO stopped', timeout=3000)
        P.fill('#speakTxt', 'should be refused'); P.click('#bSpeak'); expect(P.locator('#log')).to_contain_text('✘ Speaking — ECHO is stopped'); P.click('#bStart'); expect(D.locator('#disc')).to_be_hidden(); expect(P.locator('#pPower')).to_have_text('ECHO running', timeout=3000)
    check('Stop ECHO disconnects the display; commands are honestly refused; Start restores it', stopstart)
    def perms():
        D.click('#menuBtn'); D.click('#drawer [data-go=remote]'); D.uncheck('#rpMode'); P.click('#bLive'); expect(P.locator('#log')).to_contain_text('✘ Switched to live presence — Not allowed'); assert 'AI' in D.inner_text('#modeChip'); D.check('#rpMode')
    check('owner permissions set on the display are enforced', perms)

    P.screenshot(path='/tmp/phone.png'); D.screenshot(path='/tmp/display_remote.png')

    print('Reconnection')
    def reconnect():
        global server
        server.terminate(); server.wait(); expect(P.locator('#pRelay')).to_have_text('Reconnecting…', timeout=15000); expect(P.locator('#banner')).to_contain_text('interrupted')
        P.fill('#speakTxt', 'during outage'); assert P.locator('#bSpeak').is_disabled(), 'buttons must be disabled while offline'
        server = start_server(); expect(P.locator('#pRelay')).to_have_text('Relay connected', timeout=30000); expect(P.locator('#pDisp')).to_have_text('Display online', timeout=30000)
        P.click('#bSpeak'); expect(P.locator('#log')).to_contain_text('✔ Speaking', timeout=8000); expect(D.locator('#caption')).to_contain_text('during outage')
    check('server restart: both sides reconnect by themselves, pairing survives, commands work again', reconnect)

    print('Removing devices')
    def remove():
        D.click('#menuBtn'); D.click('#drawer [data-go=remote]'); expect(D.locator('#devList')).to_contain_text('Test Pixel', timeout=10000); D.click('#devList [data-rm]'); expect(D.locator('#lock')).to_be_visible(); D.fill('#pinIn', 'secret123'); D.click('#pinGo')
        expect(P.locator('#pairView')).to_be_visible(timeout=8000); expect(P.locator('#pairMsg')).to_contain_text('no longer paired'); expect(D.locator('#devList')).to_contain_text('No phones paired', timeout=5000)
    check('removing the phone (owner-authenticated) cuts it off at once', remove)
    def old_token():
        raw = open(os.path.join(DATA, 'remote.json')).read(); assert 'secretHash' in raw and '"secret"' not in raw and '"token"' not in raw, 'plaintext secret on disk'
    check('server stores only hashes of secrets', old_token)
    check('no JavaScript errors on either page', lambda: (_ for _ in ()).throw(AssertionError('; '.join(errors))) if errors else None)
    br.close()
finally:
    server.terminate()
ok = sum(1 for r in results if r[0] == '✔'); print(f'\n{ok}/{len(results)} passed'); sys.exit(1 if failed else 0)
