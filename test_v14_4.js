const fs = require('fs');
const vm = require('vm');

function makeElement(id) {
    return {
        id,
        value: '',
        innerHTML: '',
        innerText: '',
        textContent: '',
        style: {},
        className: '',
        classList: { add() {}, remove() {}, toggle() {} },
        setAttribute() {},
        appendChild() {},
        remove() {},
        addEventListener() {},
        focus() {}
    };
}

const storage = new Map();
const elements = new Map();
const context = {
    console,
    setTimeout,
    clearTimeout,
    AbortController,
    Promise,
    JSON,
    Math,
    Date,
    String,
    Number,
    RegExp,
    encodeURIComponent,
    decodeURIComponent,
    btoa: value => Buffer.from(value, 'binary').toString('base64'),
    atob: value => Buffer.from(value, 'base64').toString('binary'),
    localStorage: {
        getItem: key => storage.has(key) ? storage.get(key) : null,
        setItem: (key, value) => storage.set(key, String(value)),
        removeItem: key => storage.delete(key)
    },
    sessionStorage: {
        getItem: key => storage.has(`s:${key}`) ? storage.get(`s:${key}`) : null,
        setItem: (key, value) => storage.set(`s:${key}`, String(value)),
        removeItem: key => storage.delete(`s:${key}`)
    },
    window: {},
    document: {
        body: { appendChild() {} },
        createElement: id => makeElement(id),
        getElementById(id) {
            if (!elements.has(id)) elements.set(id, makeElement(id));
            return elements.get(id);
        }
    },
    DOMParser: class {
        parseFromString() {
            return { querySelectorAll: () => [] };
        }
    },
    fetch: async () => ({ ok: true, json: async () => ({}), text: async () => '' }),
    alert(message) {
        throw new Error(`Unexpected alert: ${message}`);
    }
};
context.globalThis = context;
context.window = context;

vm.createContext(context);
vm.runInContext(fs.readFileSync('rules.js', 'utf8'), context, { filename: 'rules.js' });
vm.runInContext(fs.readFileSync('api.js', 'utf8'), context, { filename: 'api.js' });

vm.runInContext(`
    const parsedFence = parseJsonFromModelText('Hinweis vorab\\n\\\`\\\`\\\`json\\n{"summary":"ok","nested":{"value":1}}\\n\\\`\\\`\\\`\\nNachtrag');
    if (parsedFence.summary !== 'ok' || parsedFence.nested.value !== 1) throw new Error('Markdown JSON recovery failed');

    const parsedArray = parseJsonFromModelText('prefix [{"name":"A"},{"name":"B"}] suffix');
    if (!Array.isArray(parsedArray) || parsedArray.length !== 2) throw new Error('Array JSON recovery failed');

    if (sanitizeExternalUrl('javascript:alert(1)') !== '') throw new Error('Unsafe URL was not rejected');
    if (sanitizeExternalUrl('www.example.com') !== 'https://www.example.com') throw new Error('www URL normalization failed');
    if (isSafeImageUrl('javascript:alert(1)')) throw new Error('Unsafe image URL was accepted');
`, context);

(async () => {
    await vm.runInContext(`
        (async () => {
            const calls = [];
            const originalParser = DOMParser;
            const originalFetch = fetch;
            const originalEngine = executeKIEngine;
            sessionStorage.setItem('op_google_key_session', 'legacy-key');
            localStorage.setItem('op_google_cx', 'legacy-cx');
            DOMParser = class {
                parseFromString(html) {
                    return { querySelectorAll: () => html === 'empty' ? [] : [{ textContent: html }] };
                }
            };
            try {
                fetch = async (url, options) => {
                    calls.push(url);
                    if (options.credentials !== 'omit') throw new Error('Proxy should not send credentials');
                    return {
                        ok: true,
                        json: async () => ({ contents: 'empty' }),
                        text: async () => ' duck result '
                    };
                };
                const result = await fetchSearchSnippets('test product');
                if (result.provider !== 'DuckDuckGo' || result.snippets[0] !== 'duck result') {
                    throw new Error('Expected fallback after an empty primary response');
                }
                if (calls.length !== 2 || !calls[0].startsWith('https://api.allorigins.win/') ||
                    !calls[1].startsWith('https://corsproxy.io/') || window.__lastSearchTrace.join('>') !== 'duckduckgo') {
                    throw new Error('Unexpected search routing with legacy Google credentials');
                }

                fetch = (url, { signal }) => {
                    if (url.startsWith('https://api.allorigins.win/')) {
                        return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
                    }
                    return Promise.resolve({ ok: false });
                };
                if ((await fetchDuckDuckGoScrape('test timeout', 5)).length !== 0) {
                    throw new Error('Timed-out and blocked proxies must return no evidence');
                }

                let lookupResult = '';
                globalThis.openView = () => {};
                globalThis.showLoading = () => {};
                const originalRenderResults = renderSearchResults;
                globalThis.renderFallbackUI = () => { lookupResult = 'miss'; };
                renderSearchResults = products => { lookupResult = products[0]?.product_name; };
                document.getElementById('searchInput').value = 'Testprodukt';
                globalThis.fetchJsonWithTimeout = async url => ({ products: url.includes('openfoodfacts') ? [
                    { code: '12345678', product_name: 'Testprodukt', ingredients_text: 'Wasser' }
                ] : [] });
                fetch = async () => { throw new Error('Database search must not call a web proxy'); };
                await executeDatabaseSearch();
                if (lookupResult !== 'Testprodukt') throw new Error('Database hit failed without Google');
                globalThis.fetchJsonWithTimeout = async () => ({ products: [] });
                await executeDatabaseSearch();
                if (lookupResult !== 'miss') throw new Error('Database miss must offer the fallback UI');
                renderSearchResults = originalRenderResults;

                let shownNotice = '';
                globalThis.openView = () => {};
                globalThis.showLoading = () => {};
                globalThis.renderFallbackUI = (_barcode, _name, _term, notice) => { shownNotice = notice; };
                executeKIEngine = async () => { throw new Error('AI should not guess from the product name'); };
                fetch = async () => ({ ok: false });
                await triggerKIExtraktion('test-code', 'example product');
                if (!shownNotice.includes('Keine verwertbaren Webtreffer')) throw new Error('Expected a visible no-evidence notice');
            } finally {
                DOMParser = originalParser;
                fetch = originalFetch;
                executeKIEngine = originalEngine;
            }
        })()
    `, context);

    await vm.runInContext(`
        (async () => {
            let usedProvider = '';
            callGeminiAPI = async () => { usedProvider = 'gemini'; return { ok: true }; };
            callDeepSeekAPI = async () => { usedProvider = 'deepseek'; return { ok: true }; };
            document.getElementById('activeModelSelect').value = 'deepseek';
            await executeKIEngine('vision prompt', 'data:image/png;base64,AAAA');
            if (usedProvider !== 'gemini') throw new Error('Image analysis did not force Gemini Vision');
        })()
    `, context);

    console.log('V14.4 parser/search/security tests passed');
})().catch(error => {
    console.error(error);
    process.exit(1);
});
