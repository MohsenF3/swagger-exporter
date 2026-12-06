import { MAX_BYTES } from './contract.ts';

export async function openWorkspace(text?: string, hash = '', source = '', browser = chrome): Promise<void> {
  const tab = await browser.tabs.create({ url: browser.runtime.getURL('workspace.html'), active: !text });
  if (!text) return;
  if (tab.id === undefined) throw new Error('Workspace tab unavailable. Retry extraction.');
  const id = tab.id;
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      expired = true;
      reject(new Error('Workspace transfer failed. Retry extraction; keep popup open while loading.'));
    }, 8000);
  });
  async function transfer(): Promise<void> {
    while (!expired) {
      const reply = await browser.runtime.sendMessage({ type: 'import-spec', targetTab: id, text, hash, source }).catch((error: unknown) => {
        if (!(error instanceof Error) || !error.message.includes('Receiving end does not exist')) throw error;
      });
      if (expired) return;
      if (reply?.received === false) throw new Error('Specification import failed. Review workspace for details.');
      if (reply?.received === true) {
        try { await browser.tabs.update(id, { active: true }); return; }
        catch { throw new Error('Workspace received specification but could not activate its tab. Open workspace tab manually.'); }
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  try { await Promise.race([transfer(), deadline]); } finally { clearTimeout(timer); }
}

export async function receiveWorkspace(load: (text: string, hash: string, source: string) => void, onError: (error: unknown) => void, browser = chrome): Promise<() => void> {
  const tab = await browser.tabs.getCurrent();
  const listener = (message: unknown, sender: chrome.runtime.MessageSender, respond: (reply: { received: boolean }) => void) => {
    if (sender.id !== browser.runtime.id || sender.url !== browser.runtime.getURL('popup.html')) return;
    if (!message || typeof message !== 'object') return;
    const input = message as Record<string, unknown>;
    if (tab?.id === undefined || input.type !== 'import-spec' || input.targetTab !== tab.id) return;
    if (typeof input.text !== 'string' || input.text.length > MAX_BYTES || typeof input.hash !== 'string' || input.hash.length > 8192) return;
    try {
      load(input.text, input.hash, typeof input.source === 'string' ? input.source.slice(0, 100) : 'Swagger');
      respond({ received: true });
    } catch (error) {
      onError(error);
      respond({ received: false });
    }
  };
  browser.runtime.onMessage.addListener(listener);
  return () => browser.runtime.onMessage.removeListener(listener);
}
