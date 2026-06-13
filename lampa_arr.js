(function () {
    'use strict';

    /**
     * Lampa → Radarr/Sonarr plugin
     * Добавляет на карточку фильма/сериала кнопку "На закачку (arr)".
     *
     * Режимы:
     *   1) Авто  — добавляет тайтл в Radarr/Sonarr с searchForMovie/searchForMissingEpisodes:true
     *              (arr сам выбирает лучший релиз через индексеры — как автопоиск).
     *   2) Ручной — после добавления делает GET /release и показывает список релизов
     *              (LostFilm / MegaPeer / NoNaMe ...) c качеством, размером, сидами.
     *              Пользователь выбирает раздачу → POST /release отправляет её на скачку.
     *              Это аналог Interactive Search в веб-морде Sonarr/Radarr.
     *
     * Авторизация: заголовок X-Api-Key.
     * Источники API: Radarr/Sonarr API v3.
     */

    var PLUGIN_ID = 'lampa_arr';
    var PLUGIN_NAME = 'Radarr/Sonarr';

    // ---------- Хелперы настроек ----------
    function cfg(key, def) {
        return Lampa.Storage.get('arr_' + key, def);
    }

    function radarrBase() {
        return (cfg('radarr_url', 'http://192.168.1.20:7878') + '').replace(/\/+$/, '');
    }
    function sonarrBase() {
        return (cfg('sonarr_url', 'http://192.168.1.20:8989') + '').replace(/\/+$/, '');
    }

    // ---------- Низкоуровневый HTTP через XHR (чтобы слать X-Api-Key и тело) ----------
    function arrRequest(method, url, apikey, body, done, fail) {
        try {
            var xhr = new XMLHttpRequest();
            xhr.open(method, url, true);
            xhr.timeout = 60000;
            xhr.setRequestHeader('X-Api-Key', apikey);
            if (body) xhr.setRequestHeader('Content-Type', 'application/json');
            xhr.onreadystatechange = function () {
                if (xhr.readyState !== 4) return;
                if (xhr.status >= 200 && xhr.status < 300) {
                    var data = null;
                    try { data = xhr.responseText ? JSON.parse(xhr.responseText) : {}; }
                    catch (e) { data = {}; }
                    done(data, xhr.status);
                } else {
                    fail(xhr.status, xhr.responseText);
                }
            };
            xhr.ontimeout = function () { fail(-1, 'timeout'); };
            xhr.onerror = function () { fail(-2, 'network error'); };
            xhr.send(body ? JSON.stringify(body) : null);
        } catch (e) {
            fail(-3, '' + e);
        }
    }

    // ---------- Утилиты ----------
    function fmtSize(bytes) {
        if (!bytes) return '';
        var u = ['B', 'KB', 'MB', 'GB', 'TB'];
        var i = 0, b = bytes;
        while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
        return b.toFixed(b >= 10 || i < 2 ? 0 : 1) + ' ' + u[i];
    }

    function noty(msg) {
        Lampa.Noty.show(msg);
    }

    // Достаём из карточки тип и идентификаторы
    function extractCard(render_data) {
        var m = render_data.movie || render_data;
        var isSerial = !!(m.number_of_seasons || m.seasons || m.first_air_date || m.name);
        return {
            isSerial: isSerial,
            tmdb_id: m.id,
            imdb_id: m.imdb_id || '',
            title: m.title || m.name || m.original_title || m.original_name || '',
            year: ((m.release_date || m.first_air_date || '') + '').slice(0, 4)
        };
    }

    // ---------- Получение qualityProfileId и rootFolder (берём первый, если не задан) ----------
    function resolveDefaults(base, apikey, wantRoot, cb) {
        // qualityprofile
        arrRequest('GET', base + '/api/v3/qualityprofile', apikey, null, function (profiles) {
            var qpId = parseInt(cfg('quality_id', 0), 10);
            if (!qpId && profiles && profiles.length) qpId = profiles[0].id;
            arrRequest('GET', base + '/api/v3/rootfolder', apikey, null, function (roots) {
                var root = wantRoot;
                if (!root && roots && roots.length) root = roots[0].path;
                cb(qpId, root, profiles || [], roots || []);
            }, function () { cb(qpId, wantRoot, profiles || [], []); });
        }, function () { cb(0, wantRoot, [], []); });
    }

    // =========================================================
    //  RADARR (фильмы)
    // =========================================================
    function radarrFlow(card, manual) {
        var base = radarrBase();
        var apikey = cfg('radarr_key', '');
        if (!apikey) { noty('Radarr: не задан API-ключ в настройках плагина'); return; }
        if (!card.tmdb_id) { noty('Не удалось получить TMDb id фильма'); return; }

        noty('Radarr: проверяю фильм…');

        // Сначала проверим, нет ли фильма уже в Radarr
        arrRequest('GET', base + '/api/v3/movie', apikey, null, function (movies) {
            var existing = null;
            for (var i = 0; i < movies.length; i++) {
                if (movies[i].tmdbId === card.tmdb_id) { existing = movies[i]; break; }
            }
            if (existing) {
                if (manual) interactiveRadarr(base, apikey, existing.id, card);
                else { noty('Radarr: фильм уже добавлен, запускаю поиск'); commandSearch(base, apikey, 'MoviesSearch', { movieIds: [existing.id] }); }
                return;
            }
            // Добавляем фильм
            resolveDefaults(base, apikey, cfg('radarr_root', '/data/movies'), function (qpId, root) {
                if (!root) { noty('Radarr: не найден root folder'); return; }
                var body = {
                    tmdbId: card.tmdb_id,
                    title: card.title,
                    qualityProfileId: qpId,
                    rootFolderPath: root,
                    monitored: true,
                    minimumAvailability: 'released',
                    addOptions: { searchForMovie: !manual } // авто-поиск только в авто-режиме
                };
                arrRequest('POST', base + '/api/v3/movie', apikey, body, function (added) {
                    if (manual) {
                        noty('Radarr: фильм добавлен, ищу раздачи…');
                        // небольшая задержка, чтобы Radarr подхватил запись
                        setTimeout(function () { interactiveRadarr(base, apikey, added.id, card); }, 1500);
                    } else {
                        noty('✓ Radarr: «' + card.title + '» добавлен, идёт автопоиск');
                    }
                }, function (st, txt) { noty('Radarr ошибка добавления: ' + st); });
            });
        }, function (st) { noty('Radarr недоступен (' + st + ')'); });
    }

    function interactiveRadarr(base, apikey, movieId, card) {
        noty('Radarr: получаю список раздач…');
        arrRequest('GET', base + '/api/v3/release?movieId=' + movieId, apikey, null, function (releases) {
            showReleases(releases, base, apikey, 'radarr', card);
        }, function (st) { noty('Radarr: поиск раздач не удался (' + st + ')'); });
    }

    // =========================================================
    //  SONARR (сериалы)
    // =========================================================
    function sonarrFlow(card, manual) {
        var base = sonarrBase();
        var apikey = cfg('sonarr_key', '');
        if (!apikey) { noty('Sonarr: не задан API-ключ в настройках плагина'); return; }

        noty('Sonarr: ищу сериал…');

        // Sonarr нужен tvdbId — резолвим через lookup по tmdb id
        var term = card.tmdb_id ? ('tmdb:' + card.tmdb_id) : card.title;
        arrRequest('GET', base + '/api/v3/series/lookup?term=' + encodeURIComponent(term), apikey, null, function (found) {
            if (!found || !found.length) {
                // запасной вариант — поиск по названию
                arrRequest('GET', base + '/api/v3/series/lookup?term=' + encodeURIComponent(card.title), apikey, null, function (f2) {
                    if (!f2 || !f2.length) { noty('Sonarr: сериал не найден по «' + card.title + '»'); return; }
                    sonarrAddOrFind(base, apikey, f2[0], card, manual);
                }, function (st) { noty('Sonarr lookup ошибка: ' + st); });
                return;
            }
            sonarrAddOrFind(base, apikey, found[0], card, manual);
        }, function (st) { noty('Sonarr недоступен (' + st + ')'); });
    }

    function sonarrAddOrFind(base, apikey, lookup, card, manual) {
        var tvdbId = lookup.tvdbId;
        // Проверим, есть ли уже сериал
        arrRequest('GET', base + '/api/v3/series', apikey, null, function (series) {
            var existing = null;
            for (var i = 0; i < series.length; i++) {
                if (series[i].tvdbId === tvdbId) { existing = series[i]; break; }
            }
            if (existing) {
                if (manual) chooseSonarrSeason(base, apikey, existing, card);
                else { noty('Sonarr: сериал уже есть, ищу пропущенные'); commandSearch(base, apikey, 'MissingEpisodeSearch', {}); }
                return;
            }
            resolveDefaults(base, apikey, cfg('sonarr_root', '/data/tv'), function (qpId, root) {
                if (!root) { noty('Sonarr: не найден root folder'); return; }
                var body = {
                    tvdbId: tvdbId,
                    title: lookup.title,
                    qualityProfileId: qpId,
                    rootFolderPath: root,
                    monitored: true,
                    seasonFolder: true,
                    addOptions: {
                        searchForMissingEpisodes: !manual,
                        monitor: 'all'
                    }
                };
                arrRequest('POST', base + '/api/v3/series', apikey, body, function (added) {
                    if (manual) {
                        noty('Sonarr: сериал добавлен, открываю выбор сезона…');
                        setTimeout(function () { chooseSonarrSeason(base, apikey, added, card); }, 1800);
                    } else {
                        noty('✓ Sonarr: «' + lookup.title + '» добавлен, идёт автопоиск');
                    }
                }, function (st) { noty('Sonarr ошибка добавления: ' + st); });
            });
        }, function (st) { noty('Sonarr недоступен (' + st + ')'); });
    }

    // Выбор сезона → затем релизы по сезону
    function chooseSonarrSeason(base, apikey, series, card) {
        var seasons = (series.seasons || []).filter(function (s) { return s.seasonNumber > 0; });
        if (!seasons.length) { noty('Sonarr: у сериала нет сезонов'); return; }
        var items = seasons.map(function (s) {
            return { title: 'Сезон ' + s.seasonNumber, season: s.seasonNumber };
        });
        Lampa.Select.show({
            title: 'Выберите сезон',
            items: items,
            onSelect: function (it) {
                noty('Sonarr: ищу раздачи сезона ' + it.season + '…');
                arrRequest('GET', base + '/api/v3/release?seriesId=' + series.id + '&seasonNumber=' + it.season, apikey, null, function (releases) {
                    showReleases(releases, base, apikey, 'sonarr', card);
                }, function (st) { noty('Sonarr: поиск раздач сезона не удался (' + st + ')'); });
            },
            onBack: function () { Lampa.Controller.toggle('content'); }
        });
    }

    // =========================================================
    //  ОБЩЕЕ: показ списка релизов и отправка выбранного
    // =========================================================
    function showReleases(releases, base, apikey, kind, card) {
        if (!releases || !releases.length) {
            noty('Раздачи не найдены через индексеры');
            return;
        }
        // сортируем по сидам по убыванию
        releases.sort(function (a, b) { return (b.seeders || 0) - (a.seeders || 0); });

        var items = releases.slice(0, 50).map(function (r) {
            var q = (r.quality && r.quality.quality && r.quality.quality.name) || '';
            var seeds = (typeof r.seeders === 'number') ? r.seeders : '?';
            var ind = r.indexer || '';
            var subline = [q, fmtSize(r.size), '↑' + seeds, ind].filter(Boolean).join('  ·  ');
            return {
                title: r.title,
                subtitle: subline,
                guid: r.guid,
                indexerId: r.indexerId,
                rejected: (r.rejected && r.rejections && r.rejections.length) ? r.rejections.join('; ') : ''
            };
        });

        Lampa.Select.show({
            title: 'Раздачи: ' + (card.title || ''),
            items: items,
            onSelect: function (it) {
                if (it.rejected) {
                    // предупреждаем, но всё равно даём отправить
                    Lampa.Select.show({
                        title: 'Релиз отклонён фильтром',
                        items: [
                            { title: 'Всё равно скачать', force: true, guid: it.guid, indexerId: it.indexerId },
                            { title: 'Отмена', cancel: true }
                        ],
                        onSelect: function (c) {
                            if (c.cancel) { Lampa.Controller.toggle('content'); return; }
                            grabRelease(base, apikey, kind, it.guid, it.indexerId, card);
                        },
                        onBack: function () { Lampa.Controller.toggle('content'); }
                    });
                    return;
                }
                grabRelease(base, apikey, kind, it.guid, it.indexerId, card);
            },
            onBack: function () { Lampa.Controller.toggle('content'); }
        });
    }

    function grabRelease(base, apikey, kind, guid, indexerId, card) {
        noty('Отправляю на скачку…');
        var body = { guid: guid, indexerId: indexerId };
        arrRequest('POST', base + '/api/v3/release', apikey, body, function () {
            noty('✓ Отправлено в ' + (kind === 'radarr' ? 'Radarr' : 'Sonarr') + ' → качается');
            Lampa.Controller.toggle('content');
        }, function (st, txt) {
            noty('Ошибка отправки релиза (' + st + ')');
        });
    }

    // Запуск команды поиска (авто) — для уже добавленных
    function commandSearch(base, apikey, name, extra) {
        var body = { name: name };
        if (extra) for (var k in extra) body[k] = extra[k];
        arrRequest('POST', base + '/api/v3/command', apikey, body, function () {
            noty('✓ Запущен поиск (' + name + ')');
        }, function (st) { noty('Ошибка команды поиска: ' + st); });
    }

    // =========================================================
    //  КНОПКА НА КАРТОЧКЕ
    // =========================================================
    function addButton(e) {
        if (e.type !== 'complite') return;
        var render = e.object.activity.render();
        var card = extractCard(e.data);

        // не дублируем
        if (render.find('.arr-send-btn').length) return;

        var label = card.isSerial ? 'Sonarr ⬇' : 'Radarr ⬇';
        var btn = $('<div class="full-start__button selector arr-send-btn" style="">' +
            '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">' +
            '<path d="M12 3v12m0 0l-4-4m4 4l4-4M5 21h14" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
            '</svg><span>' + label + '</span></div>');

        btn.on('hover:enter', function () {
            // меню режимов
            Lampa.Select.show({
                title: card.isSerial ? 'Sonarr — что сделать?' : 'Radarr — что сделать?',
                items: [
                    { title: '🔎 Выбрать раздачу вручную', mode: 'manual' },
                    { title: '⚡ Добавить и качать автоматически', mode: 'auto' }
                ],
                onSelect: function (it) {
                    var manual = it.mode === 'manual';
                    if (card.isSerial) sonarrFlow(card, manual);
                    else radarrFlow(card, manual);
                },
                onBack: function () { Lampa.Controller.toggle('content'); }
            });
        });

        // вставляем рядом с остальными кнопками карточки
        var holder = render.find('.full-start-new__buttons');
        if (!holder.length) holder = render.find('.full-start__buttons');
        if (holder.length) holder.append(btn);
    }

    // =========================================================
    //  НАСТРОЙКИ ПЛАГИНА
    // =========================================================
    function addSettings() {
        Lampa.SettingsApi.addComponent({
            component: PLUGIN_ID,
            name: PLUGIN_NAME,
            icon: '<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M12 3v12m0 0l-4-4m4 4l4-4M5 21h14" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>'
        });

        var params = [
            ['radarr_url', 'Radarr URL', 'http://192.168.1.20:7878'],
            ['radarr_key', 'Radarr API-ключ', ''],
            ['radarr_root', 'Radarr root folder', '/data/movies'],
            ['sonarr_url', 'Sonarr URL', 'http://192.168.1.20:8989'],
            ['sonarr_key', 'Sonarr API-ключ', ''],
            ['sonarr_root', 'Sonarr root folder', '/data/tv']
        ];

        params.forEach(function (p) {
            Lampa.SettingsApi.addParam({
                component: PLUGIN_ID,
                param: { name: 'arr_' + p[0], type: 'input', values: '', default: p[2] },
                field: { name: p[1] },
                onChange: function (v) { Lampa.Storage.set('arr_' + p[0], v); }
            });
        });
    }

    // =========================================================
    //  ИНИЦИАЛИЗАЦИЯ
    // =========================================================
    function startPlugin() {
        if (window.plugin_lampa_arr_ready) return;
        window.plugin_lampa_arr_ready = true;

        addSettings();
        Lampa.Listener.follow('full', addButton);
    }

    if (window.appready) startPlugin();
    else {
        Lampa.Listener.follow('app', function (e) {
            if (e.type === 'ready') startPlugin();
        });
    }
})();
