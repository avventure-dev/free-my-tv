/*
 * Browse (web/ on LG and Samsung): the services it offers, the genre rows, the request each row makes and the app a
 * title opens in. TMDB is a stand-in here. Run by tools/test-web.sh.
 */
'use strict';
var fs = require('fs'), path = require('path'), vm = require('vm');

var PROVIDERS = [
  {provider_id: 8, provider_name: 'Netflix'},
  {provider_id: 119, provider_name: 'Amazon Prime Video'},
  {provider_id: 2100, provider_name: 'Netflix Amazon Channel'},   // sold inside another app: never a service
  {provider_id: 307, provider_name: 'Globoplay'}
];

/** data.js with a TMDB key, a TV in Brazil with `apps`, `stored` Home Settings and TMDB answering from the tables. */
function run(apps, stored) {
  var requests = [], timers = [];
  function XHR() {}
  XHR.prototype.open = function (method, url) { this.url = url; };
  XHR.prototype.setRequestHeader = function () {};
  XHR.prototype.send = function () {
    var x = this, url = x.url, body = null;
    requests.push(url);
    if (url.indexOf('/watch/providers/') >= 0) body = {results: PROVIDERS};
    else if (url.indexOf('/genre/movie/list') >= 0) body = {genres: [{id: 28, name: 'Ação'}, {id: 16, name: 'Animação'}]};
    else if (url.indexOf('/genre/tv/list') >= 0) body = {genres: []};
    else if (url.indexOf('/discover/') >= 0) {
      body = {results: [
        {id: 1, title: 'Com pôster', poster_path: '/p1.jpg', backdrop_path: '/b1.jpg'},
        {id: 2, title: 'Sem pôster', poster_path: null},
        {id: 3, name: 'Série', poster_path: '/p3.jpg'}
      ]};
    } else if (/\/3\/movie\/1\?/.test(url)) {
      body = {title: 'Com pôster', original_title: 'Com pôster', original_language: 'pt', genres: [], runtime: 90,
        'watch/providers': {results: {BR: {flatrate: [PROVIDERS[3]]}}}};
    }
    timers.push(function () {
      x.readyState = 4;
      x.status = body ? 200 : 404;
      x.responseText = JSON.stringify(body);
      x.onreadystatechange();
    });
  };
  var saved = {'fmtv.prefs': JSON.stringify(stored || {})};
  var sandbox = {
    window: {CONFIG: {tmdbKey: 'k', tmdbRegion: 'BR', showCrypto: false}},
    navigator: {language: 'pt-BR'},
    localStorage: {
      getItem: function (k) { return saved.hasOwnProperty(k) ? saved[k] : null; },
      setItem: function (k, v) { saved[k] = v; }
    },
    I18N: {lang: 'pt', base: 'pt', locale: function () { return 'pt-BR'; }, name: function (s) { return s; }, digits: String},
    TV: {zone: function () { return 'America/Sao_Paulo'; }},
    Trakt: {available: function () { return false; }, signedIn: function () { return false; }, stamp: function () { return ''; }},
    tr: function (s) { return s; },
    trf: function (s, v) { return s.replace(/\{(\w+)\}/g, function (all, k) { return v[k]; }); },
    plural: function (s) { return s; },
    XMLHttpRequest: XHR
  };
  var code = fs.readFileSync(path.join(__dirname, '..', 'web', 'data.js'), 'utf8');
  vm.runInNewContext(code, sandbox, {filename: 'web/data.js'});
  sandbox.Data.setApps(apps);
  function settle() { for (var guard = 0; timers.length && guard < 500; guard++) timers.shift()(); }
  return {Data: sandbox.Data, requests: requests, settle: settle};
}

var failures = 0;
function expect(actual, want, label) {
  if (actual === want) return;
  failures++;
  console.error('FAIL ' + label + ': got ' + JSON.stringify(actual) + ', want ' + JSON.stringify(want));
}
function param(url, name) {
  var m = new RegExp('[?&]' + name.replace('.', '\\.') + '=([^&]*)').exec(url);
  return m ? decodeURIComponent(m[1]) : null;
}

var NETFLIX = {id: 'netflix', title: 'Netflix'}, PRIME = {id: 'amazon', title: 'Prime Video'};
var GLOBO = {id: 'globoplay', title: 'Globoplay'}, YOUTUBE = {id: 'youtube.leanback.v4', title: 'YouTube'};

// The services: only the TV's streaming apps that TMDB lists in the region, in our order.
var t = run([YOUTUBE, GLOBO, NETFLIX]), got = null;
t.Data.browseServices(function (err, list) { got = list; });
t.settle();
expect(got && got.map(function (s) { return s.key; }).join(','), 'netflix,globoplay', 'services on the TV, not YouTube or Prime');

// The genre rows: TMDB's names in the TV's language, English where TMDB has none, and Sports from our catalogue.
var rows = null;
t.Data.browseGenres('movie', function (list) { rows = list; });
t.settle();
expect(rows[0].name, 'Ação', 'TMDB name for Action');
expect(rows[1].name, 'Adventure', 'fallback name for Adventure');
expect(rows[rows.length - 1].id, 'k6075', 'Sports last, as a keyword');
expect(rows[rows.length - 1].name, 'genre|Sports', 'Sports from the catalogue');
expect(rows.some(function (r) { return r.id === 16; }), true, 'Animation listed');

// A row for all services: every service's providers, the genre, by subscription; titles without a poster stay out.
var items = null;
t.Data.browseRow('movie', '', 28, null, function (err, list) { items = list; });
t.settle();
var url = t.requests.filter(function (u) { return u.indexOf('/discover/movie') >= 0; })[0];
expect(param(url, 'with_watch_providers'), '8|307', 'all services: Netflix and Globoplay, not a channel inside Prime');
expect(param(url, 'with_genres'), '28', 'the genre');
expect(param(url, 'watch_region'), 'BR', 'the region');
expect(param(url, 'with_watch_monetization_types'), 'flatrate', 'by subscription only');
expect(items.map(function (p) { return p.id; }).join(','), '1,3', 'titles with a poster');
expect(items[0].app, null, 'all services: the app is found when opened');

// Opening one: its details say which of the TV's services has it.
t.Data.browseResolve(items[0], function () {});
t.settle();
expect(items[0].app, 'globoplay', 'resolved to Globoplay');

// One service picked: only its providers, and the titles already know their app. Asked once, then kept.
var one = null, before = t.requests.length;
t.Data.browseRow('movie', 'netflix', 'k6075', null, function (err, list) { one = list; });
t.settle();
var url2 = t.requests[t.requests.length - 1];
expect(param(url2, 'with_watch_providers'), '8', 'Netflix only');
expect(param(url2, 'with_keywords'), '6075', 'Sports as a keyword');
expect(param(url2, 'with_genres'), null, 'no genre for the keyword row');
expect(one[0].app, 'netflix', 'Netflix row: app known');
t.Data.browseRow('movie', 'netflix', 'k6075', null, function () {});
t.settle();
expect(t.requests.length, before + 1, 'the same row again: from memory');

// Cartoons and anime off: no Animation row, and every row leaves it out.
var noAnim = run([NETFLIX], {hideAnimation: true}), rows2 = null;
noAnim.Data.browseGenres('movie', function (list) { rows2 = list; });
noAnim.Data.browseRow('tv', '', 18, null, function () {});
noAnim.settle();
expect(rows2.some(function (r) { return r.id === 16; }), false, 'no Animation row');
var url3 = noAnim.requests.filter(function (u) { return u.indexOf('/discover/tv') >= 0; })[0];
expect(param(url3, 'without_genres'), '16', 'Animation left out of the rows');

// No streaming app TMDB knows: no services and empty rows, without asking TMDB for titles.
var bare = run([YOUTUBE]), empty = null;
bare.Data.browseRow('movie', '', 28, null, function (err, list) { empty = list; });
bare.settle();
expect(empty.length, 0, 'no services: empty row');
expect(bare.requests.some(function (u) { return u.indexOf('/discover/') >= 0; }), false, 'no discover request');


// Best rated, at least 7: the best rated first, only titles with enough votes to mean it.
var sorted = run([NETFLIX]);
sorted.Data.browseRow('movie', '', 35, {sort: 'top', rating: 7}, function () {});
sorted.Data.browseRow('tv', '', 18, {sort: 'new'}, function () {});
sorted.settle();
var top = sorted.requests.filter(function (u) { return u.indexOf('/discover/movie') >= 0; })[0];
expect(param(top, 'sort_by'), 'vote_average.desc', 'top rated: by rating');
expect(param(top, 'vote_average.gte'), '7', 'at least 7');
expect(param(top, 'vote_count.gte'), '300', 'top rated movies: enough votes');
var recent = sorted.requests.filter(function (u) { return u.indexOf('/discover/tv') >= 0; })[0];
expect(param(recent, 'sort_by'), 'first_air_date.desc', 'recent shows: by first air date');
expect(/first_air_date\.lte=\d{4}-\d\d-\d\d/.test(recent), true, 'recent: already released');
expect(param(recent, 'vote_average.gte'), null, 'no rating asked: no rating filter');

if (failures) process.exit(1);
console.log('WebBrowseTest: all checks passed.');
