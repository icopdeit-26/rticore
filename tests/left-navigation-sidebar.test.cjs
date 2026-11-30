const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');

test('RTICORE menu renders on the left and reuses role-filtered canonical navigation',()=>{
  const shell=read('src/components/layout/AppShell.tsx');
  const side=read('src/components/layout/Sidebar.tsx');
  assert.match(shell,/<Sidebar role=\{role\}[\s\S]+<main className=/);
  assert.match(side,/navigationForRole\(role\)/);
  assert.match(side,/group\.items\.filter/);
  assert.match(side,/aria-current=\{active\?'page'/);
  assert.match(side,/rticore-left-sidebar-desktop/);
  assert.match(side,/rticore-left-sidebar-mobile/);
  assert.match(side,/desktopOpen\?'w-80 border-r':'w-0'/);
  assert.match(side,/inset-y-0 left-0/);
  assert.match(side,/border-r border-white\/20/);
  assert.doesNotMatch(side,/inset-y-0 right-0/);

  assert.doesNotMatch(side,/const\s+roles\s*=|hardcodedUsers|demoAdmin/i);
});

test('header button toggles mobile drawer and desktop panel with accessible labels',()=>{
  const shell=read('src/components/layout/AppShell.tsx');
  const header=read('src/components/layout/Navbar.tsx');
  const side=read('src/components/layout/Sidebar.tsx');
  assert.match(shell,/useState\(true\)/);
  assert.match(shell,/setDesktopMenuOpen\(value=>!value\)/);
  assert.match(shell,/setMobileMenuOpen\(value=>!value\)/);
  assert.match(shell,/onToggleMenu=\{onToggleMenu\}/);
  assert.match(header,/aria-controls="rticore-left-sidebar-desktop" aria-expanded=\{desktopMenuOpen\}/);
  assert.match(header,/aria-controls="rticore-left-sidebar-mobile" aria-expanded=\{mobileMenuOpen\}/);
  assert.match(header,/PanelLeftClose/);
  assert.match(header,/PanelLeftOpen/);
  assert.ok(header.indexOf('<Link href="/"')<header.indexOf('rticore-left-sidebar-desktop'));

  assert.match(side,/onClick=\{onClose\}/);
  assert.match(side,/event\.key==='Escape'/);
  assert.match(side,/aria-modal="true"/);
  assert.match(side,/document\.body\.style\.overflow='hidden'/);
});

test('sidebar offers keyword search, active route, compact groups, and saved desktop preference',()=>{
  const side=read('src/components/layout/Sidebar.tsx');
  const shell=read('src/components/layout/AppShell.tsx');
  assert.match(side,/type="search"/);
  assert.match(side,/group\.label\.toLocaleLowerCase/);
  assert.match(side,/item\.label\.toLocaleLowerCase/);
  assert.match(side,/<details key=/);
  assert.match(side,/pathname\.startsWith\(item\.href\s*\+\s*'\/'\)/);
  assert.match(side,/aria-current=\{active\?'page':undefined\}/);
  assert.match(shell,/localStorage\.getItem\('rticore:left-navigation-open'\)/);
  assert.match(shell,/localStorage\.setItem\('rticore:left-navigation-open'/);
});

test('desktop sidebar panel and outer width agree while retaining white and gold styling',()=>{
 const side=read('src/components/layout/Sidebar.tsx');
 const outer=side.match(/desktopOpen\?'(w-\d+) border-r':'w-0'/);
 const inner=side.match(/id="rticore-left-sidebar-desktop"[\s\S]*?className="[^"]*\b(w-\d+)\b[^"]*"/);
 assert.ok(outer&&inner,'Desktop sidebar width contract missing');
 assert.equal(outer[1],inner[1],'Sidebar content must not be clipped by a narrower container');
 assert.match(side,/bg-white/);assert.match(side,/bg-amber-100\/70/);assert.match(side,/focus-visible:outline-amber-500/);
});

test('sidebar removes redundant Workspace summary and keeps accessible collapse beside search',()=>{
 const side=read('src/components/layout/Sidebar.tsx');
 assert.doesNotMatch(side,/Semua tim\. Satu ruang kerja\.|totalMenus|Role: \{role\}|>Workspace<|logo-rti-light\.png/);
 assert.match(side,/Cari menu<\/label>[\s\S]*?onClick=\{onClose\}[\s\S]*?aria-label="Sembunyikan sidebar kiri"/);
 assert.match(side,/autoFocus=\{mobile\}/);
 assert.match(side,/navigationForRole\(role\)/);
});
