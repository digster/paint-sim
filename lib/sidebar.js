/* =============================================================================
 * lib/sidebar.js — chapter manifest + sidebar injection.
 *
 * The single source of truth for the chapter index. Adding a new chapter
 * means editing the CHAPTERS array here AND creating the HTML file. No
 * server-side template, no build step.
 *
 * Each chapter HTML page has an empty <aside id="sidebar"></aside> and calls
 *
 *     PS.sidebar.inject('06');             // foundational chapter 06
 *     PS.sidebar.inject('a02');            // advanced chapter 02
 *
 * The id is matched against the `id` field in the manifest.
 *
 * Also installs a small chapter-nav helper that renders prev/next links at
 * the bottom of the page (`PS.sidebar.installChapterNav('06')`).
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS, 'core.js must load before sidebar.js');

  const SB = (PS.sidebar = {});

  // ---------------------------------------------------------------------------
  // Chapter manifest. Order is rendering order. The `href` is relative from
  // the chapter file's location -- we have two cases:
  //   - foundational chapters live in chapters/, so links to other foundational
  //     chapters use './XX-name.html' and links to advanced chapters use
  //     '../advanced/XX-name.html'.
  // We sidestep the relative-path hassle by storing href without a leading
  // path and resolving it at inject() time based on PS.sidebar._basePath.
  // ---------------------------------------------------------------------------

  SB.CHAPTERS = [
    // Foundations
    { id: 'index', track: 'top',   num: '',    title: 'Home',                             file: 'index.html' },
    { id: '01',    track: 'found', num: '01',  title: 'Intro & canvas',                   file: 'chapters/01-intro.html' },
    { id: '02',    track: 'found', num: '02',  title: 'RGB additive mixing',              file: 'chapters/02-color-additive.html' },
    { id: '03',    track: 'found', num: '03',  title: 'Subtractive (CMY)',                file: 'chapters/03-color-subtractive.html' },
    { id: '04',    track: 'found', num: '04',  title: 'Kubelka\u2013Munk',                file: 'chapters/04-kubelka-munk.html' },
    { id: '05',    track: 'found', num: '05',  title: 'Paper & brush',                    file: 'chapters/05-paper-and-brush.html' },
    { id: '06',    track: 'found', num: '06',  title: 'Wet-on-dry',                       file: 'chapters/06-wet-on-dry.html' },
    { id: '07',    track: 'found', num: '07',  title: 'Capillary wet-on-wet',             file: 'chapters/07-capillary-wet-on-wet.html' },
    { id: '08',    track: 'found', num: '08',  title: 'Fluid flow',                       file: 'chapters/08-fluid-flow.html' },
    { id: '09',    track: 'found', num: '09',  title: 'Edges & granulation',              file: 'chapters/09-edge-darkening-granulation.html' },
    { id: '10',    track: 'found', num: '10',  title: 'Backruns',                         file: 'chapters/10-backruns.html' },
    { id: '11',    track: 'found', num: '11',  title: 'WebGL2 transition',                file: 'chapters/11-webgl-transition.html' },
    { id: '12',    track: 'found', num: '12',  title: 'Paint app',                        file: 'chapters/12-paint-app.html' },

    // Advanced
    { id: 'aindex', track: 'adv',  num: '',    title: 'Advanced overview',                file: 'advanced/index.html' },
    { id: 'a01',   track: 'adv',   num: '01',  title: 'GPU primer',                       file: 'advanced/01-gpu-primer.html' },
    { id: 'a02',   track: 'adv',   num: '02',  title: 'Spectral colour',                  file: 'advanced/02-spectral-color.html' },
    { id: 'a03',   track: 'adv',   num: '03',  title: 'Spectral K\u2013M',                file: 'advanced/03-spectral-km.html' },
    { id: 'a04',   track: 'adv',   num: '04',  title: 'Stable Fluids',                    file: 'advanced/04-stam-fluids.html' },
    { id: 'a05',   track: 'adv',   num: '05',  title: 'Shallow water (GPU)',              file: 'advanced/05-shallow-water-gpu.html' },
    { id: 'a06',   track: 'adv',   num: '06',  title: 'SPH water',                        file: 'advanced/06-sph-water.html' },
    { id: 'a07',   track: 'adv',   num: '07',  title: 'Lattice-Boltzmann',                file: 'advanced/07-lattice-boltzmann.html' },
    { id: 'a08',   track: 'adv',   num: '08',  title: 'Paper-coupled transport',          file: 'advanced/08-paper-coupled-transport.html' },
    { id: 'a09',   track: 'adv',   num: '09',  title: 'Multi-layer pigment',              file: 'advanced/09-multi-layer-pigment.html' },
    { id: 'a10',   track: 'adv',   num: '10',  title: 'Edge physics',                     file: 'advanced/10-edge-physics.html' },
    { id: 'a11',   track: 'adv',   num: '11',  title: 'Rendering pipeline',               file: 'advanced/11-rendering-pipeline.html' },
    { id: 'a12',   track: 'adv',   num: '12',  title: 'Realistic paint app',              file: 'advanced/12-realistic-paint-app.html' }
  ];

  // ---------------------------------------------------------------------------
  // Resolve a chapter `file` to a relative href that works from the page that
  // is calling inject(). We figure out depth from the current location's
  // pathname.
  // ---------------------------------------------------------------------------

  function basePrefix() {
    // Determine how many ../ to prepend to file paths so they resolve
    // relative to project root regardless of which subdirectory we're in.
    const path = location.pathname;
    // 'index.html' at root: 0 levels up.
    // 'chapters/05-...html': 1 level up.
    // 'advanced/02-...html': 1 level up.
    // We count slashes after the last "paint-sim/" if present, else after
    // the trailing /.
    // Simplest reliable heuristic for file:// : count occurrences of '/' in
    // path that come after the last 'paint-sim/' segment.
    const idx = path.lastIndexOf('/paint-sim/');
    let tail;
    if (idx !== -1) {
      tail = path.slice(idx + '/paint-sim/'.length);
    } else {
      // Fallback: assume the page lives directly in / or /folder/.
      const parts = path.split('/');
      tail = parts[parts.length - 2] === '' ? parts[parts.length - 1] : parts.slice(-2).join('/');
    }
    const depth = (tail.match(/\//g) || []).length;
    let p = '';
    for (let i = 0; i < depth; i++) p += '../';
    return p;
  }

  // ---------------------------------------------------------------------------
  // Inject the sidebar into <aside id="sidebar">.
  // ---------------------------------------------------------------------------

  SB.inject = function (currentId) {
    const host = document.getElementById('sidebar');
    PS.assert(host, 'sidebar.inject: <aside id="sidebar"> not found');
    const prefix = basePrefix();

    function chapterLink(ch) {
      const a = document.createElement('a');
      a.href = prefix + ch.file;
      if (ch.id === currentId) a.className = 'current';
      const num = document.createElement('span');
      num.className = 'num';
      num.textContent = ch.num || '';
      a.appendChild(num);
      a.appendChild(document.createTextNode(ch.title));
      const li = document.createElement('li');
      li.appendChild(a);
      return li;
    }

    host.innerHTML = '';

    const brand = document.createElement('div');
    brand.className = 'brand';
    const brandLink = document.createElement('a');
    brandLink.href = prefix + 'index.html';
    brandLink.textContent = 'paint-sim';
    brand.appendChild(brandLink);
    host.appendChild(brand);

    function section(title, items) {
      if (items.length === 0) return;
      const h = document.createElement('h3');
      h.textContent = title;
      const ol = document.createElement('ol');
      for (let i = 0; i < items.length; i++) ol.appendChild(chapterLink(items[i]));
      host.appendChild(h);
      host.appendChild(ol);
    }

    const top = SB.CHAPTERS.filter(function (c) { return c.track === 'top'; });
    const found = SB.CHAPTERS.filter(function (c) { return c.track === 'found'; });
    const adv = SB.CHAPTERS.filter(function (c) { return c.track === 'adv'; });
    section('', top);
    section('Foundations', found);
    section('Advanced', adv);
  };

  // ---------------------------------------------------------------------------
  // Render prev/next chapter nav at the bottom of a chapter <main>.
  // ---------------------------------------------------------------------------

  SB.installChapterNav = function (currentId) {
    const list = SB.CHAPTERS.filter(function (c) { return c.track !== 'top'; });
    const i = list.findIndex(function (c) { return c.id === currentId; });
    if (i < 0) return;
    const main = document.querySelector('main.content');
    if (!main) return;

    const wrap = document.createElement('nav');
    wrap.className = 'chapter-nav';
    const prefix = basePrefix();

    function link(ch, label, align) {
      const a = document.createElement('a');
      a.href = prefix + ch.file;
      a.style.textAlign = align;
      a.innerHTML = '<span class="label">' + label + '</span>' + ch.num + ' &middot; ' + ch.title;
      return a;
    }

    if (i > 0) {
      wrap.appendChild(link(list[i - 1], 'Previous', 'left'));
    } else {
      wrap.appendChild(document.createElement('span'));
    }
    if (i < list.length - 1) {
      wrap.appendChild(link(list[i + 1], 'Next', 'right'));
    } else {
      wrap.appendChild(document.createElement('span'));
    }
    main.appendChild(wrap);
  };

})();
