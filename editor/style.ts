export const css = `
*{box-sizing:border-box}
html.dark{color-scheme:dark}html.light{color-scheme:light}
body{margin:0;height:100vh;overflow:hidden;font:14px/1.55 var(--orca-font-sans);color:var(--orca-foreground);background:var(--orca-background)}
button,select,input,textarea{font:inherit;color:inherit}
button,select,input,textarea{background:var(--orca-background);border:1px solid var(--orca-border);border-radius:6px;padding:4px 9px}
button{cursor:pointer}button:hover:not(:disabled){background:var(--orca-accent)}button:disabled{opacity:.5;cursor:default}
button.primary{background:var(--orca-primary);color:var(--orca-primary-foreground);border-color:transparent}
button.primary:hover:not(:disabled){background:var(--orca-primary);opacity:.88}
button.link{border:0;padding:0;background:none;text-decoration:underline;text-underline-offset:3px;text-align:left}
:focus-visible{outline:2px solid var(--orca-ring);outline-offset:1px}
[hidden]{display:none!important}
.muted{color:var(--orca-muted-foreground)}
#app{height:100%;display:flex;flex-direction:column}
.bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;padding:12px 20px;border-bottom:1px solid var(--orca-border)}
.bar h1{font-size:16px;margin:0 6px 0 0}
.bar label{display:flex;align-items:center;gap:6px;color:var(--orca-muted-foreground);font-size:13px}
.bar select{max-width:190px;color:var(--orca-foreground)}
.grow{flex:1}
.view{flex:1;min-height:0;overflow:auto}
.board{display:flex;gap:14px;padding:16px 20px;min-height:100%}
.column{flex:1 0 190px;max-width:320px;border-radius:10px;padding:10px;background:color-mix(in srgb,var(--orca-muted) 55%,transparent)}
.column.over{outline:2px solid var(--orca-ring)}
.column h2{font-size:13px;margin:0 4px 10px;display:flex;gap:8px;align-items:center}
.column h2 .muted{font-weight:400}
.dot{width:8px;height:8px;border-radius:50%;background:var(--c,#888);flex:none}
.column h2 .name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.column h2.grab{cursor:grab;user-select:none;touch-action:none}
.column h2 .closed{flex:none;white-space:nowrap;font-size:11px;font-weight:400;color:var(--orca-muted-foreground);border:1px solid var(--orca-border);border-radius:4px;padding:0 5px;line-height:17px}
.column h2 .settings{margin:-3px -3px -3px auto;padding:0 6px;border:0;background:none;color:var(--orca-muted-foreground);line-height:22px}
.column h2 .settings:hover{background:var(--orca-accent);color:var(--orca-foreground)}
.column.lifted{position:fixed;z-index:9;pointer-events:none;overflow:hidden;box-shadow:0 8px 24px #0005;background:var(--orca-muted)}
.column.ghost{opacity:.35}
.add{flex:none;align-self:flex-start;border-style:dashed;background:none;color:var(--orca-muted-foreground);padding:8px 14px;border-radius:10px;white-space:nowrap}
.menu{position:fixed;z-index:15;width:288px;max-height:calc(100vh - 80px);overflow:auto;display:flex;flex-direction:column;gap:10px;padding:12px;border:1px solid var(--orca-border);border-radius:10px;background:var(--orca-popover);color:var(--orca-popover-foreground);box-shadow:0 8px 28px #0006;font-size:13px}
.menu .row{display:flex;gap:8px}.menu .row>input{flex:1;min-width:0}.menu .row>button:only-of-type{flex:none}
.menu code{font-family:var(--orca-font-mono);font-size:.92em;overflow-wrap:anywhere}
.menu .small{font-size:12px;line-height:1.45}
.menu .check{display:flex;gap:8px;align-items:center;margin-bottom:-6px}
.menu select{width:100%}
.menu button.danger{color:var(--orca-destructive)}
.swatches{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.swatches .swatch{width:19px;height:19px;padding:0;border-radius:50%;background:var(--c);border:2px solid transparent}
.swatches .swatch:hover:not(:disabled){background:var(--c);border-color:var(--orca-muted-foreground)}
.swatches .swatch[aria-pressed=true]{border-color:var(--orca-foreground)}
.swatches input[type=color]{width:26px;height:22px;padding:0;border:0;background:none;cursor:pointer}
.card{display:block;width:100%;text-align:left;padding:10px 11px;margin:0 0 8px;background:var(--orca-card);color:var(--orca-card-foreground);border:1px solid var(--orca-border);border-radius:8px;cursor:pointer;user-select:none;touch-action:none}
.card:hover{border-color:var(--orca-ring)}
.card.lifted{position:fixed;z-index:9;pointer-events:none;box-shadow:0 8px 24px #0005;transform:rotate(1.5deg)}
.card.ghost{opacity:.35}
.card .top{display:flex;justify-content:space-between;gap:8px;font-size:12px;color:var(--orca-muted-foreground)}
.card .title{font-weight:550;margin:2px 0 6px;overflow-wrap:anywhere}
.tags{display:flex;flex-wrap:wrap;gap:4px}
.tag{font-size:11.5px;line-height:18px;padding:0 7px;border-radius:4px;background:color-mix(in srgb,hsl(var(--h) 65% 50%) 24%,transparent)}
.warn{font-size:12px;color:var(--orca-destructive);margin-top:6px}
.center{max-width:520px;margin:12vh auto 0;padding:0 24px;text-align:center}
.center h2{font-size:17px;margin:0 0 6px}
.center code,.md code{font-family:var(--orca-font-mono);font-size:.9em;background:var(--orca-muted);border-radius:4px;padding:1px 5px}
.problems{margin:14px 20px 0;padding:8px 14px;border:1px solid var(--orca-destructive);border-radius:8px;font-size:13px}
.problems ul{margin:6px 0;padding-left:18px}
.doc{max-width:820px;margin:0 auto;padding:28px 32px 80px}
.doc .title{width:100%;font-size:26px;font-weight:700;border-color:transparent;padding:2px 6px;margin-left:-7px}
.doc .title:hover{border-color:var(--orca-border)}
.props{display:grid;grid-template-columns:90px 1fr;gap:6px 12px;align-items:center;padding:12px 0 18px;border-bottom:1px solid var(--orca-border);margin-bottom:18px}
.props>span:nth-child(odd){color:var(--orca-muted-foreground);font-size:13px}
.props input{width:100%;max-width:420px;border-color:transparent;padding-left:6px;margin-left:-7px}.props input:hover{border-color:var(--orca-border)}
.props select{margin-left:-7px}
.md{overflow-wrap:anywhere;font-size:15px;line-height:1.65}
.md>:first-child{margin-top:0}.md>:last-child{margin-bottom:0}
.md h1,.md h2,.md h3,.md h4,.md h5,.md h6{line-height:1.35;font-weight:650;margin:1.5em 0 .35em}
.md h1{font-size:1.75em}.md h2{font-size:1.4em}.md h3{font-size:1.2em}.md h4{font-size:1.05em}.md h5{font-size:.95em}.md h6{font-size:.88em;color:var(--orca-muted-foreground)}
.md p{margin:.45em 0}
.md ul,.md ol{margin:.35em 0;padding-left:1.6em}.md li{margin:.15em 0;padding-left:.15em}.md li>p{margin:.2em 0}
.md li::marker{color:var(--orca-muted-foreground)}
.md li:has(>input[type=checkbox]),.md li:has(>p>input[type=checkbox]:first-child){list-style:none;margin-left:-1.45em}.md li:has(>input[type=checkbox])>:is(ul,ol),.md li:has(>p>input[type=checkbox]:first-child)>:is(ul,ol){margin-left:1.45em}
.md input[type=checkbox]{width:15px;height:15px;margin:0 .5em 0 0;vertical-align:-2px;accent-color:var(--orca-primary);opacity:1}
.md code{color:color-mix(in srgb,#e5484d 72%,var(--orca-foreground))}
.md pre{background:var(--orca-muted);padding:14px 16px;border-radius:8px;overflow:auto;margin:.7em 0;font-size:13px;line-height:1.55;overflow-wrap:normal}.md pre,.md pre code{font-family:var(--orca-font-mono)}.md pre code{background:none;padding:0;color:inherit;font-size:inherit}
.md blockquote{margin:.7em 0;padding:.1em 0 .1em 1em;border-left:3px solid var(--orca-foreground)}
.md .table{overflow-x:auto;margin:.7em 0}.md table{border-collapse:collapse;overflow-wrap:normal}.md th,.md td{border:1px solid color-mix(in srgb,var(--orca-foreground) 18%,transparent);padding:6px 11px;text-align:left;vertical-align:top;min-width:64px}.md th{background:color-mix(in srgb,var(--orca-muted) 60%,transparent);font-weight:600}
.md hr{border:0;border-top:1px solid color-mix(in srgb,var(--orca-foreground) 18%,transparent);margin:1.4em 0}
.md strong{font-weight:680}.md del{color:var(--orca-muted-foreground)}
.md button.link{font-weight:inherit;font-style:inherit;text-decoration-color:color-mix(in srgb,currentColor 45%,transparent)}.md button.link:hover{background:none;text-decoration-color:currentColor}
.md .dead{border-bottom:1px dotted var(--orca-muted-foreground)}
.md kbd{font:.85em var(--orca-font-mono);padding:1px 6px;border:1px solid color-mix(in srgb,var(--orca-foreground) 25%,transparent);border-bottom-width:2px;border-radius:5px}
.md sub,.md sup{line-height:0}.md mark{background:color-mix(in srgb,#eab308 35%,transparent);color:inherit;border-radius:3px;padding:0 2px}.md details{margin:.5em 0}.md summary{cursor:pointer}
.media-note{display:inline-block;padding:3px 10px;border:1px dashed var(--orca-muted-foreground);border-radius:6px;font-size:.92em;color:var(--orca-muted-foreground);max-width:100%}
.picture{display:block;max-width:100%;border:0;padding:0;background:none;cursor:zoom-in;margin:.5em 0}.picture:hover:not(:disabled){background:none}
.picture img{display:block;max-width:100%;border-radius:6px}
.visual{margin:.9em 0}.visual .cap{display:flex;gap:10px;align-items:center;font-size:12.5px;color:var(--orca-muted-foreground);margin-bottom:6px}.visual .cap button{margin-left:auto;flex:none;padding:1px 8px}
.visual iframe{display:block;width:100%;height:120px;border:0;background:transparent}
.visual.large{position:fixed;inset:0;z-index:20;margin:0;padding:16px 24px;background:var(--orca-background);display:flex;flex-direction:column}.visual.large iframe{flex:1;height:auto!important}
.zoom{position:fixed;inset:0;z-index:20;width:100%;border:0;border-radius:0;background:#000c;display:grid;place-items:center;padding:24px;cursor:zoom-out}.zoom:hover:not(:disabled){background:#000c}
.zoom img{max-width:calc(100vw - 48px);max-height:calc(100vh - 48px);min-width:min(60vw,800px);object-fit:contain}
.md.small,.entry .md,.preview .md,.said .md{font-size:14px}
.panel{margin-top:28px;padding:16px;border:1px solid var(--orca-border);border-radius:10px;background:var(--orca-card)}
.panel h2{font-size:15px;margin:0 0 10px}
.options{display:grid;gap:8px;margin-bottom:12px}
.option{display:flex;gap:12px;align-items:flex-start;padding:10px 12px;border:1px solid var(--orca-border);border-radius:8px}
.option:hover{border-color:var(--orca-ring)}
.option>button{flex:none;min-width:36px;font-weight:650}.option>.md{flex:1;min-width:0;cursor:pointer;padding-top:3px}
.option:has(>button[aria-pressed=true]){border-color:var(--orca-primary);box-shadow:inset 0 0 0 1px var(--orca-primary)}
.option>button[aria-pressed=true]{background:var(--orca-primary);color:var(--orca-primary-foreground)}
.option>.tag{flex:none;margin-top:5px}
.option.picked{border-color:var(--orca-primary)}.option.passed{opacity:.62}.option.passed:hover,.option.picked:hover{border-color:inherit}.answered .option>.md{cursor:auto}.key{flex:none;min-width:36px;padding:4px 0;font-weight:650;text-align:center}
.question{margin:22px 0;padding:16px;border:1px solid var(--orca-ring);border-radius:10px;background:var(--orca-card)}.question.answered{border-color:var(--orca-border)}
.question .problems{margin:0 0 12px}.question>.options{margin-top:12px}.question>.md{margin:8px 0}.question summary{cursor:pointer;font-size:13px;color:var(--orca-muted-foreground);margin-bottom:8px}
.ask{display:flex;flex-wrap:wrap;gap:4px 12px;align-items:baseline;font-size:12.5px}.inline p{margin:0}.ask h2{font-size:17px;margin:0}
.said{margin:10px 0;padding:8px 12px;border-left:3px solid var(--orca-border);font-size:14px}.said .muted{font-size:12.5px}
.asks{font-size:12px;margin-top:6px;color:#b7791f}
.more{width:100%}.old{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin:14px 20px 0;font-size:13px;color:var(--orca-muted-foreground)}.old button{color:var(--orca-foreground)}
.modes{display:flex;gap:4px;align-items:center;margin-bottom:6px;font-size:13px}.modes button{border-color:transparent}.modes button[aria-pressed=true]{background:var(--orca-accent)}.modes .muted{margin-left:8px}
.preview{min-height:84px;padding:8px 11px;border:1px solid var(--orca-border);border-radius:6px}
.panel textarea,.question textarea{width:100%;min-height:84px;resize:vertical;padding:8px 10px}
.dock{position:sticky;bottom:12px;z-index:2}
.all{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center;justify-content:space-between;padding:10px 16px;border:1px solid var(--orca-ring);border-radius:10px;background:var(--orca-popover);color:var(--orca-popover-foreground);box-shadow:0 4px 16px #0004}
.actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:10px}
.entry{border-top:1px solid var(--orca-border);padding:12px 0}.entry:first-of-type{border-top:0}
.entry>.md{margin:8px 0}
.states{display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center;font-size:12.5px}
.ok{color:#1f9d55}.bad{color:var(--orca-destructive)}
.toast{position:fixed;bottom:20px;left:50%;transform:translateX(-50%);max-width:80vw;padding:9px 16px;border-radius:8px;background:var(--orca-popover);color:var(--orca-popover-foreground);border:1px solid var(--orca-destructive);box-shadow:0 6px 24px #0004}
`
