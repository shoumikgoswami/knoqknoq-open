export const CSS = `
:host{all:initial;--kq-accent:#116149;--kq-on-accent:#fff;--kq-radius:8px;--kq-z:2147483000;--kq-offset:20px;--kq-bg:#fff;--kq-ink:#1B1B20;--kq-font:Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;--kq-line:color-mix(in srgb,var(--kq-ink) 16%,var(--kq-bg));
font-family:var(--kq-font)}
*{box-sizing:border-box}
.btn{position:fixed;bottom:calc(var(--kq-offset) + env(safe-area-inset-bottom,0px));z-index:var(--kq-z);display:inline-flex;align-items:center;gap:8px;min-height:48px;min-width:48px;padding:0 18px;border:0;border-radius:var(--kq-radius);background:var(--kq-accent);color:var(--kq-on-accent);font-weight:700;font-size:14px;line-height:20px;font-family:var(--kq-font);cursor:pointer;box-shadow:0 4px 12px #2D2F5026,0 2px 5px #25254614;text-decoration:none;transition:transform .16s ease-out,opacity .16s}
.btn:active{transform:translateY(1px)}
.btn:focus-visible,.x:focus-visible,.start:focus-visible{outline:3px solid var(--kq-ink);outline-offset:2px;box-shadow:0 0 0 2px var(--kq-bg)}
.r .btn{right:var(--kq-offset)}.l .btn{left:var(--kq-offset)}
.btn svg{width:20px;height:20px;flex:none}
.tease{position:fixed;bottom:calc(var(--kq-offset) + 60px + env(safe-area-inset-bottom,0px));z-index:var(--kq-z);max-width:260px;padding:10px 12px 10px 14px;border-radius:var(--kq-radius);background:var(--kq-bg);color:var(--kq-ink);font-size:14px;line-height:20px;font-family:var(--kq-font);box-shadow:0 4px 12px #2D2F5014;border:1px solid var(--kq-line);display:flex;gap:8px;align-items:flex-start}
.r .tease{right:var(--kq-offset)}.l .tease{left:var(--kq-offset)}
.x{position:relative;border:0;background:none;color:inherit;font-size:18px;line-height:20px;min-width:24px;min-height:24px;cursor:pointer;padding:0}
.x::after{content:"";position:absolute;left:50%;top:50%;width:44px;height:44px;transform:translate(-50%,-50%)}
.panel{position:fixed;bottom:calc(var(--kq-offset) + 60px + env(safe-area-inset-bottom,0px));z-index:var(--kq-z);width:min(380px,calc(100vw - 24px));height:min(520px,calc(100dvh - 100px));background:var(--kq-bg);border-radius:var(--kq-radius);border:1px solid var(--kq-line);box-shadow:0 16px 48px #1515281F;overflow:hidden;transform-origin:bottom right;opacity:0;transform:translateY(5px) scale(.98);transition:opacity .2s ease-out,transform .2s ease-out;visibility:hidden}
.l .panel{transform-origin:bottom left}
.r .panel{right:var(--kq-offset)}.l .panel{left:var(--kq-offset)}
.panel.on{opacity:1;transform:none;visibility:visible}
.panel.off{transition:opacity .14s ease-in,transform .14s ease-in,visibility 0s .14s}
.panel[hidden]{display:none}
iframe{display:block;width:100%;height:100%;border:0;background:var(--kq-bg)}
.fb{padding:24px;font-size:15px;line-height:23px;font-family:var(--kq-font);color:var(--kq-ink)}
.fb a{color:inherit}
.inline{position:relative;width:100%;min-height:var(--kq-h,520px);border:1px solid var(--kq-line);border-radius:var(--kq-radius);overflow:hidden;background:var(--kq-bg);color:var(--kq-ink);display:flex;align-items:center;justify-content:center}
.inline iframe{position:absolute;inset:0;height:100%}
.start{position:static;box-shadow:none}
@media (max-width:480px){.panel{width:calc(100vw - 16px);height:calc(100dvh - 88px);right:8px!important;left:8px!important}}
@media (prefers-reduced-motion:reduce){.btn,.panel,.panel.off{transition:none;transform:none!important}}
`;
