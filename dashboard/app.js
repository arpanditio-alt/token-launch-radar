// Token Launch Radar dashboard. Reads window.RADAR (data.js, written beside this page by
// main.ts from the same board as board.json) and renders the ranked board, a filterable /
// sortable table, a per-protocol detail view with the model arithmetic and the farm plan,
// the live-token set that calibrates the model, and the method. No network, no framework:
// every byte shown is already in data.js, and farm steps are displayed exactly as board.json
// carries them.
(function () {
  'use strict';
  var DATA = window.RADAR;
  if (!DATA) return;
  var app = document.getElementById('board');
  var PAGE = 50;
  var state = {
    q: '', category: 'all', chain: 'all', tier: 'all', tab: 'pre-token',
    sort: 'implied', dir: -1, selected: null, showAll: false
  };

  // ------------------------------------------------------------ formatting
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return '$' + Math.round(n);
  }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(days)) + 'd';
  }
  function chainsText(r, max) {
    if (!r.chains || r.chains.length === 0) return 'an unnamed chain';
    var shown = r.chains.slice(0, max).join(', ');
    return r.chains.length > max ? shown + ' +' + (r.chains.length - max) + ' more' : shown;
  }

  // The model in one function, mirroring lib/model.ts scoreProtocol: the page recomputes a
  // row from its snapshot figures and checks the number board.json carries, so the screen
  // and the board are visibly the same arithmetic.
  function impliedOf(row) {
    var m = DATA.model;
    var growth = Math.min(m.growth_cap, Math.max(m.growth_floor, row.change_7d === null ? 0 : row.change_7d));
    var growthMult = 1 + (growth / 100) * m.growth_weight;
    var age = row.age_days === null ? m.unknown_age_days : row.age_days;
    var maturity = m.maturity_floor + (Math.min(age, m.maturity_days) / m.maturity_days) * m.maturity_range;
    var breadth = 1 + Math.min(Math.max(row.chains.length - 1, 0), m.breadth_max_chains) * m.breadth_per_chain;
    return Math.max(1, Math.round(row.tvl_usd * row.model.peer_multiple * growthMult * maturity * breadth));
  }

  // ------------------------------------------------------------ tiny DOM helper
  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'text') node.textContent = attrs[k];
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
        else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined || child === false) continue;
      if (Array.isArray(child)) child.forEach(function (c) { if (c) node.appendChild(c); });
      else if (typeof child === 'string') node.appendChild(document.createTextNode(child));
      else node.appendChild(child);
    }
    return node;
  }

  // ------------------------------------------------------------ state in the hash
  function readHash() {
    var params = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    if (params.get('q')) state.q = params.get('q');
    if (params.get('category')) state.category = params.get('category');
    if (params.get('chain')) state.chain = params.get('chain');
    if (params.get('tier')) state.tier = params.get('tier');
    if (params.get('tab')) state.tab = params.get('tab');
    if (params.get('p')) state.selected = params.get('p');
  }
  function writeHash() {
    var params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.category !== 'all') params.set('category', state.category);
    if (state.chain !== 'all') params.set('chain', state.chain);
    if (state.tier !== 'all') params.set('tier', state.tier);
    if (state.tab !== 'pre-token') params.set('tab', state.tab);
    if (state.selected) params.set('p', state.selected);
    var next = params.toString();
    window.history.replaceState(null, '', next ? '#' + next : window.location.pathname + window.location.search);
  }

  // ------------------------------------------------------------ filtering / sorting
  function filteredRows() {
    var q = state.q.trim().toLowerCase();
    return DATA.rows.filter(function (r) {
      if (state.category !== 'all' && (r.category || 'Other') !== state.category) return false;
      if (state.chain !== 'all' && r.chains.indexOf(state.chain) < 0) return false;
      if (state.tier === 'watchlist' && !r.watchlist) return false;
      if (state.tier === 'early' && r.watchlist) return false;
      if (!q) return true;
      var hay = [r.name, r.slug, r.category || '', r.chains.join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }
  function sortedRows(list) {
    var key = state.sort;
    function value(r) {
      if (key === 'name') return r.name.toLowerCase();
      if (key === 'tvl') return r.tvl_usd;
      if (key === 'growth') return r.change_7d === null ? -Infinity : r.change_7d;
      if (key === 'age') return r.age_days === null ? -1 : r.age_days;
      if (key === 'multiple') return r.model.peer_multiple;
      if (key === 'score') return r.radar_score;
      return r.implied_value_usd;
    }
    return list.slice().sort(function (a, b) {
      var av = value(a), bv = value(b);
      if (av < bv) return -state.dir;
      if (av > bv) return state.dir;
      return a.rank - b.rank;
    });
  }
  function isFiltered() {
    return state.q !== '' || state.category !== 'all' || state.chain !== 'all' || state.tier !== 'all';
  }

  // ------------------------------------------------------------ header / hero / podium
  function header() {
    return el('header', { class: 'top' },
      el('div', { class: 'brand' },
        el('span', { class: 'mark', 'aria-hidden': 'true' }),
        el('span', null,
          el('span', { class: 'brand-name', text: 'TOKEN LAUNCH RADAR' }),
          el('span', { class: 'brand-sub', text: 'Protocols that record no token yet, ranked by what a launch could be worth' })
        )
      ),
      el('div', { class: 'top-meta' },
        el('span', { class: 'chip' }, 'Snapshot ', el('b', { text: DATA.as_of })),
        el('span', { class: 'chip' }, 'Source ', el('b', { text: 'DefiLlama protocol index' })),
        el('span', { class: 'chip' }, 'Model ', el('b', { text: DATA.model_version }))
      )
    );
  }

  function hero() {
    var top = DATA.rows[0];
    return el('section', { class: 'hero' },
      el('div', null,
        el('p', { class: 'eyebrow', text: 'Pre-token radar · peer-calibrated' }),
        el('h1', null, DATA.watchlist_size + ' watchlist protocols, ', el('span', { class: 'hl', text: 'ranked by implied launch value' })),
        el('p', { class: 'lede' },
          'Every protocol with at least ', el('b', { text: fmtUsd(DATA.floor_usd) + ' TVL' }),
          ' and no token on record is on the board, plus ', el('b', { text: DATA.early_size + ' early protocols' }),
          ' below that floor. Implied value is calibrated from the live-token protocols in the same snapshot — ' +
          'what the market actually pays per dollar of TVL in each category — not a flat guess. ' +
          'It is a model, not a promise: no token, allocation or price is guaranteed.'
        )
      ),
      el('div', { class: 'facts' },
        el('div', { class: 'fact' }, el('span', { text: 'Watchlist covered' }),
          el('b', { text: DATA.watchlist_size + ' / ' + DATA.watchlist_size }),
          el('small', { text: 'the floor, never the ceiling' })),
        el('div', { class: 'fact' }, el('span', { text: 'Pre-token rows ranked' }),
          el('b', { text: String(DATA.board_size) }),
          el('small', { text: DATA.early_size + ' early, below the floor' })),
        el('div', { class: 'fact' }, el('span', { text: 'Live-token set aside' }),
          el('b', { text: String(DATA.live_size) }),
          el('small', { text: 'shown as facts, never ranked' })),
        el('div', { class: 'fact' }, el('span', { text: 'Strongest signal' }),
          el('b', { text: fmtUsd(top.implied_value_usd) }),
          el('small', { text: top.name + ' · rank 1 implied value' }))
      )
    );
  }

  function podium() {
    return el('section', { class: 'podium', 'aria-label': 'Top three by implied value' },
      DATA.rows.slice(0, 3).map(function (r) {
        return el('button', {
          class: 'card', type: 'button',
          onclick: function () { openDetail(r.slug); }
        },
          el('span', { class: 'place', text: 'RANK ' + r.rank + (r.watchlist ? ' · WATCHLIST' : ' · EARLY') }),
          el('h3', { text: r.name }),
          el('div', { class: 'sub', text: (r.category || 'Other') + ' · ' + chainsText(r, 3) }),
          el('div', { class: 'value', text: fmtUsd(r.implied_value_usd) }),
          el('div', { class: 'range', text: 'band ' + fmtUsd(r.implied_range_usd.low) + ' – ' + fmtUsd(r.implied_range_usd.high) }),
          el('div', { class: 'meta' },
            el('span', null, 'TVL ', el('b', { text: fmtUsd(r.tvl_usd) })),
            el('span', null, '7d ', el('b', { class: r.change_7d >= 0 ? 'pos' : 'neg', text: fmtPct(r.change_7d) })),
            el('span', null, 'Score ', el('b', { text: String(r.radar_score) }))
          )
        );
      })
    );
  }

  // ------------------------------------------------------------ controls
  function selectField(id, label, value, options, onChange) {
    var select = el('select', { id: id, 'aria-label': label },
      options.map(function (o) {
        return el('option', { value: o[0], text: o[1], selected: o[0] === value ? 'selected' : null });
      })
    );
    select.addEventListener('change', function () { onChange(select.value); });
    return el('div', { class: 'field' }, el('label', { for: id, text: label }), select);
  }

  function controls(shown) {
    var categories = Array.from(new Set(DATA.rows.map(function (r) { return r.category || 'Other'; }))).sort();
    var chainCounts = {};
    DATA.rows.forEach(function (r) { r.chains.forEach(function (c) { chainCounts[c] = (chainCounts[c] || 0) + 1; }); });
    var chains = Object.keys(chainCounts).sort(function (a, b) { return chainCounts[b] - chainCounts[a]; }).slice(0, 14);

    var search = el('input', {
      type: 'search', id: 'q', placeholder: 'Search name or chain',
      value: state.q, 'aria-label': 'Search the board'
    });
    search.addEventListener('input', function () {
      state.q = search.value; state.showAll = false; writeHash(); render(true);
    });

    function tabButton(tab, label) {
      return el('button', {
        type: 'button', 'aria-pressed': state.tab === tab ? 'true' : 'false', text: label,
        onclick: function () { state.tab = tab; writeHash(); render(); }
      });
    }

    return el('section', { class: 'controls', 'aria-label': 'Board controls' },
      el('div', { class: 'field' }, el('label', { for: 'q', text: 'Search' }), search),
      selectField('category', 'Category', state.category,
        [['all', 'All categories']].concat(categories.map(function (c) { return [c, c]; })),
        function (v) { state.category = v; state.showAll = false; writeHash(); render(); }),
      selectField('chain', 'Chain', state.chain,
        [['all', 'All chains']].concat(chains.map(function (c) { return [c, c + ' (' + chainCounts[c] + ')']; })),
        function (v) { state.chain = v; state.showAll = false; writeHash(); render(); }),
      selectField('tier', 'Tier', state.tier,
        [['all', 'Watchlist + early'], ['watchlist', 'Watchlist only'], ['early', 'Early only']],
        function (v) { state.tier = v; state.showAll = false; writeHash(); render(); }),
      el('div', { class: 'field' }, el('span', { class: 'lab', text: 'Token status' }),
        el('div', { class: 'tabs' }, tabButton('pre-token', 'Pre-token board'), tabButton('live', 'Live token'))),
      el('span', { class: 'count' },
        state.tab === 'live'
          ? el('span', null, el('b', { text: String(DATA.live.length) }), ' live-token protocols, set aside')
          : el('span', null, el('b', { text: String(shown) }), ' of ' + DATA.board_size + ' rows shown' +
              (isFiltered() ? ' · filtered' : ''))
      )
    );
  }

  // ------------------------------------------------------------ board table
  function sortHeader(key, label) {
    var active = state.sort === key;
    return el('th', { scope: 'col', 'aria-sort': active ? (state.dir < 0 ? 'descending' : 'ascending') : null },
      el('button', {
        type: 'button',
        onclick: function () {
          if (state.sort === key) state.dir = -state.dir;
          else { state.sort = key; state.dir = key === 'name' ? 1 : -1; }
          render();
        }
      }, label, active ? el('span', { 'aria-hidden': 'true', text: state.dir < 0 ? ' ↓' : ' ↑' }) : null)
    );
  }

  function boardTable() {
    var list = sortedRows(filteredRows());
    if (list.length === 0) {
      return el('div', { class: 'panel' }, el('div', { class: 'empty' },
        el('h2', { text: 'No protocol matches that filter' }),
        el('p', { text: 'Clear the search or pick another category, chain or tier to see the board again.' }),
        el('button', {
          class: 'button', type: 'button', text: 'Clear filters',
          onclick: function () {
            state.q = ''; state.category = 'all'; state.chain = 'all'; state.tier = 'all';
            writeHash(); render();
          }
        })
      ));
    }
    var visible = state.showAll ? list : list.slice(0, PAGE);
    var max = Math.max.apply(null, list.map(function (r) { return r.implied_value_usd; })) || 1;
    var tbody = el('tbody');
    visible.forEach(function (r) {
      var tr = el('tr', {
        'data-selected': state.selected === r.slug ? 'true' : 'false', tabindex: '0',
        onclick: function () { openDetail(r.slug); },
        onkeydown: function (e) {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); }
        }
      },
        el('td', { class: 'rank' + (r.rank <= 3 ? ' top' : ''), text: '#' + r.rank }),
        el('td', null, el('div', { class: 'name' },
          el('span', null, el('b', { text: r.name }),
            el('span', {
              class: 'badge ' + (r.watchlist ? 'watch' : 'early'),
              text: r.watchlist ? 'WATCHLIST' : 'EARLY'
            })),
          el('span', { class: 'sub', text: (r.category || 'Other') + ' · ' + chainsText(r, 2) })
        )),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + (r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg'), text: fmtPct(r.change_7d) }),
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', null, el('div', { class: 'multiple' },
          r.model.peer_multiple.toFixed(3) + '×',
          el('small', { text: r.model.peer_count > 0 ? r.model.peer_count + ' live peers' : 'global median' })
        )),
        el('td', null, el('div', { class: 'implied' },
          el('span', { class: 'val', text: fmtUsd(r.implied_value_usd) }),
          el('span', { class: 'range', text: fmtUsd(r.implied_range_usd.low) + ' – ' + fmtUsd(r.implied_range_usd.high) }),
          el('div', { class: 'bar', 'aria-hidden': 'true' },
            el('i', { style: 'width:' + Math.max(2, Math.round((r.implied_value_usd / max) * 100)) + '%' }))
        )),
        el('td', null, el('span', { class: 'score' },
          el('i', { style: '--w:' + r.radar_score + '%', 'aria-hidden': 'true' }), String(r.radar_score)))
      );
      tbody.appendChild(tr);
    });

    var panel = el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', {
            text: 'Pre-token protocols ranked by implied value. Select any row for its model breakdown and farm plan. ' +
              'Peer multiple is what live tokens in the category trade at per dollar of TVL, shrunk toward the global median.'
          }),
          el('thead', null, el('tr', null,
            sortHeader('implied', 'Rank'),
            sortHeader('name', 'Protocol'),
            sortHeader('tvl', 'TVL'),
            sortHeader('growth', '7d TVL'),
            sortHeader('age', 'Age, no token'),
            sortHeader('multiple', 'Peer multiple'),
            sortHeader('implied', 'Implied value'),
            sortHeader('score', 'Radar score')
          )),
          tbody
        )
      )
    );
    if (list.length > visible.length) {
      panel.appendChild(el('button', {
        class: 'show-all', type: 'button',
        text: 'Show all ' + list.length + ' rows (' + (list.length - visible.length) + ' more)',
        onclick: function () { state.showAll = true; render(); }
      }));
    }
    return panel;
  }

  // ------------------------------------------------------------ live-token table
  function liveTable() {
    var tbody = el('tbody');
    DATA.live.forEach(function (r) {
      tbody.appendChild(el('tr', null,
        el('td', null, el('span', { class: 'badge early', text: 'LIVE' })),
        el('td', null, el('div', { class: 'name' },
          el('b', { text: r.name + (r.symbol ? ' (' + r.symbol + ')' : '') }),
          el('span', { class: 'sub', text: (r.category || 'Other') + ' · ' + chainsText(r, 2) })
        )),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + (r.change_7d !== null && r.change_7d >= 0 ? 'pos' : 'neg'), text: fmtPct(r.change_7d) }),
        el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }),
        el('td', { class: 'num', text: r.mcap_to_tvl === null ? 'n/a' : r.mcap_to_tvl.toFixed(3) + '×' })
      ));
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', {
            text: 'Already trading: these protocols record a token, so their market cap is a fact, not a model. ' +
              'They are set aside from the ranking and used to calibrate each category\u2019s peer multiple.'
          }),
          el('thead', null, el('tr', null,
            el('th', { scope: 'col', text: 'Status' }),
            el('th', { scope: 'col', text: 'Protocol' }),
            el('th', { scope: 'col', text: 'TVL' }),
            el('th', { scope: 'col', text: '7d TVL' }),
            el('th', { scope: 'col', text: 'Market cap' }),
            el('th', { scope: 'col', text: 'Mcap / TVL' })
          )),
          tbody
        )
      )
    );
  }

  // ------------------------------------------------------------ method
  function methodPanel() {
    var m = DATA.model;
    var peerRows = DATA.peer_stats.filter(function (s) { return s.peers >= 2; }).slice(0, 10);
    var peerBody = el('tbody');
    peerRows.forEach(function (s) {
      peerBody.appendChild(el('tr', null,
        el('td', { text: s.category }),
        el('td', { class: 'num', text: String(s.peers) }),
        el('td', { class: 'num', text: s.median_ratio === null ? 'n/a' : s.median_ratio.toFixed(3) + '×' }),
        el('td', { class: 'num', text: s.multiple.toFixed(3) + '×' })
      ));
    });
    return el('section', { class: 'panel method', 'aria-label': 'Method' },
      el('h2', { text: 'How implied value is computed' }),
      el('p', null,
        'One function scores every row from the snapshot\u2019s own figures; no protocol name is special-cased and no row is hand-picked. ' +
        'The multiple is not assumed: it is measured from the live-token protocols in the same snapshot, category by category, ' +
        'then shrunk toward the global live median (', el('b', { text: DATA.global_median_ratio.toFixed(3) + '× TVL' }),
        ') so a category with one loud peer cannot drag its whole board with it.'
      ),
      el('div', { class: 'formula', text:
        'implied = TVL × peer_multiple(category) × (1 + clamp(7d, ' + m.growth_floor + ', ' + m.growth_cap + ')% × ' +
        m.growth_weight + ') × (' + m.maturity_floor + ' + min(age, ' + m.maturity_days + 'd)/' + m.maturity_days +
        ' × ' + m.maturity_range + ') × (1 + min(chains−1, ' + m.breadth_max_chains + ') × ' + m.breadth_per_chain + ')' }),
      el('div', { class: 'cols' },
        el('div', null, el('h3', { text: 'Selection' }), el('ul', null,
          el('li', null, el('b', { text: 'Watchlist first: ' }), 'all ' + DATA.watchlist_size + ' protocols at or above ' + fmtUsd(DATA.floor_usd) + ' TVL recording no token.'),
          el('li', null, el('b', { text: 'Early radar: ' }), 'every rankable pre-token protocol below the floor (' + DATA.early_size + ' here), largest first if the field ever outgrows the cap.'),
          el('li', null, el('b', { text: 'Excluded: ' }), 'wrapped, staked and bridged products of tokens that already trade, exchanges, and versioned pools — WBTC is not a launch that has not happened.'),
          el('li', null, el('b', { text: 'Set aside: ' }), 'live-token protocols, shown with real market caps in the Live token tab.')
        )),
        el('div', null, el('h3', { text: 'Reading the numbers' }), el('ul', null,
          el('li', null, el('b', { text: 'Band: ' }), 'uncertainty around the point estimate; wider when a category has few live peers or the listing age is unknown.'),
          el('li', null, el('b', { text: 'Radar score: ' }), 'farm priority 0–100 from scale, momentum, survival, chain breadth and peer evidence. Rank follows implied value; score says where a small farmer\u2019s time may go furthest.'),
          el('li', null, el('b', { text: 'Age: ' }), 'time since DefiLlama first listed the protocol — the best record of how long it has run recording no token. Unknown ages use ' + m.unknown_age_days + ' days and widen the band.'),
          el('li', null, el('b', { text: '7d growth is damped: ' }), 'one week of TVL is noisy, so it moves value at ' + m.growth_weight + ' weight, clamped.')
        )),
        el('div', null, el('h3', { text: 'Farm plans' }), el('ul', null,
          el('li', null, 'Seven steps per protocol, derived from its category, chains, TVL and age: wallet setup, the core action, a weekly cadence, the hold, a safety check, the claim, and the log.'),
          el('li', null, 'Every step states its ', el('b', { text: 'cost and time' }), '; capital tiers run $50–$250 by protocol size.'),
          el('li', null, 'Plans prefer a cheap chain the protocol actually runs on, and a longer hold for younger protocols.'),
          el('li', null, 'No wash trading, no paying to claim, no signing from a DM link.')
        ))
      ),
      el('div', { class: 'table-wrap' },
        el('table', { class: 'peer-table' },
          el('caption', { text: 'Peer calibration: live mcap/TVL medians by category, and the shrunk multiple the model applies.' }),
          el('thead', null, el('tr', null,
            el('th', { scope: 'col', text: 'Category' }),
            el('th', { scope: 'col', text: 'Live peers' }),
            el('th', { scope: 'col', text: 'Median mcap/TVL' }),
            el('th', { scope: 'col', text: 'Applied multiple' })
          )),
          peerBody
        )
      ),
      el('p', { class: 'risk' },
        el('b', { text: 'Risk, plainly: ' }),
        'a protocol recording no token may never issue one, may issue one with no allocation to farmers, or may already have a token its DefiLlama record does not carry. ' +
        'TVL can be mercenary, contracts can fail, and a farm position can lose money. Implied value ranks opportunity; it is not financial advice and not a price prediction.'
      )
    );
  }

  // ------------------------------------------------------------ detail dialog
  var dialog = el('dialog', { class: 'detail', id: 'detail', 'aria-labelledby': 'detail-title' });
  dialog.addEventListener('close', function () { state.selected = null; writeHash(); });

  function openDetail(slug) {
    var row = DATA.rows.filter(function (r) { return r.slug === slug; })[0];
    if (!row) return;
    state.selected = slug;
    writeHash();
    dialog.textContent = '';
    var recomputed = impliedOf(row);
    var m = row.model;

    dialog.appendChild(el('div', { class: 'detail-head' },
      el('div', null,
        el('span', { class: 'eyebrow', text: 'Rank ' + row.rank + ' of ' + DATA.board_size + (row.watchlist ? ' · watchlist' : ' · early radar') }),
        el('h2', { id: 'detail-title', text: row.name }),
        el('p', { class: 'sub', text: (row.category || 'Other') + ' · ' + chainsText(row, 99) +
          (row.listed_at ? ' · listed ' + row.listed_at : ' · listing date unknown') })
      ),
      el('button', {
        class: 'close', type: 'button', 'aria-label': 'Close details', text: 'Close',
        onclick: function () { dialog.close(); }
      })
    ));

    function cell(label, value, heroNum) {
      return el('div', { class: heroNum ? 'hero-num' : null },
        el('span', { text: label }), el('b', { text: value }));
    }
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Implied value, step by step' }),
      el('div', { class: 'equation' },
        cell('TVL', fmtUsd(row.tvl_usd)),
        cell('Peer multiple', m.peer_multiple.toFixed(3) + '×'),
        cell('Growth ×' + m.growth_multiplier.toFixed(3), fmtPct(row.change_7d) + ' / 7d'),
        cell('Maturity ×' + m.maturity_multiplier.toFixed(3), fmtAge(row.age_days) + ' no token'),
        cell('Breadth ×' + m.breadth_multiplier.toFixed(2), row.chains.length + ' chains'),
        cell('Radar score', row.radar_score + ' / 100'),
        cell('Uncertainty band', fmtUsd(row.implied_range_usd.low) + ' – ' + fmtUsd(row.implied_range_usd.high)),
        cell('Implied value', fmtUsd(row.implied_value_usd), true)
      ),
      el('p', { class: 'note' },
        'Peer evidence: ' + (m.peer_count > 0
          ? m.peer_count + ' live ' + (row.category || 'Other') + (m.peer_count === 1 ? ' protocol trades' : ' protocols trade') + ' at a clipped median ' +
            (m.peer_median_ratio === null ? 'n/a' : m.peer_median_ratio.toFixed(3) + '× TVL') +
            ', shrunk toward the global live median ' + m.global_median_ratio.toFixed(3) + '× to ' + m.peer_multiple.toFixed(3) + '×.'
          : 'no live peer in this category, so the global live median ' + m.global_median_ratio.toFixed(3) + '× applies and the band is widest.') +
        ' This page recomputes the row as ' + fmtUsd(recomputed) +
        (recomputed === row.implied_value_usd
          ? ', the same number board.json carries. '
          : ', which differs from the board — the data would be stale. ') +
        'An estimate for ranking, not a price and not a promise of a token.'
      )
    ));

    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Farm plan — concrete steps, cost and time' }),
      el('ol', { class: 'steps' }, row.farm_steps.map(function (s) {
        var at = s.indexOf(' Cost: ');
        var action = at >= 0 ? s.slice(0, at) : s;
        var tail = at >= 0 ? s.slice(at + 1) : '';
        return el('li', null, el('div', null, el('span', { text: action }),
          tail ? el('span', { class: 'cost', text: tail }) : null));
      }))
    ));

    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  }

  // ------------------------------------------------------------ render
  function render(keepFocus) {
    var activeId = keepFocus && document.activeElement ? document.activeElement.id : null;
    var selection = keepFocus && document.activeElement && document.activeElement.selectionStart;
    app.textContent = '';
    var shown = state.tab === 'live' ? DATA.live.length : filteredRows().length;
    var shell = el('div', { class: 'shell' });
    shell.appendChild(header());
    shell.appendChild(hero());
    if (state.tab === 'pre-token' && !isFiltered()) shell.appendChild(podium());
    shell.appendChild(controls(shown));
    shell.appendChild(state.tab === 'live' ? liveTable() : boardTable());
    shell.appendChild(methodPanel());
    shell.appendChild(el('footer', null,
      el('span', { text: 'Token Launch Radar · model ' + DATA.model_version + ' · snapshot ' + DATA.as_of }),
      el('span', { text: DATA.source }),
      el('span', { text: 'Offline page: no network, no tracking, data rendered from data.js.' })
    ));
    app.appendChild(shell);
    app.setAttribute('aria-busy', 'false');
    if (!dialog.isConnected) app.appendChild(dialog);
    if (state.selected && !dialog.open) openDetail(state.selected);
    if (activeId) {
      var next = document.getElementById(activeId);
      if (next) {
        next.focus();
        if (selection !== null && selection !== undefined && next.setSelectionRange) {
          try { next.setSelectionRange(selection, selection); } catch (e) { /* search inputs may refuse */ }
        }
      }
    }
  }

  readHash();
  render();
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && dialog.open) dialog.close();
  });
})();
