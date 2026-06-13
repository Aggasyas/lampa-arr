# lampa-arr — плагин Lampa → Radarr / Sonarr

Добавляет на карточку фильма/сериала в [Lampa](https://lampa.mx) кнопку **Radarr ⬇ / Sonarr ⬇**, которая отправляет тайтл на закачку через Radarr (фильмы) или Sonarr (сериалы).

## Возможности

- Кнопка появляется на каждой карточке: для фильмов — Radarr, для сериалов — Sonarr (определяется автоматически).
- Два режима по нажатию:
  - **🔎 Выбрать раздачу вручную** — плагин добавляет тайтл, делает интерактивный поиск релизов через ваши индексеры (LostFilm / MegaPeer / NoNaMe / Kinozal …) и показывает список с качеством, размером, числом сидов и индексером. Вы выбираете раздачу → она уходит в qBittorrent. Это аналог *Interactive Search* в веб-морде Sonarr/Radarr.
  - **⚡ Добавить и качать автоматически** — добавляет тайтл с авто-поиском (Radarr/Sonarr сами берут лучший релиз).
- Для сериалов — выбор сезона, затем список раздач сезона.
- Если тайтл уже есть в библиотеке — плагин не дублирует, а сразу запускает поиск.

## Установка плагина в Lampa

1. Lampa → **Настройки → Расширения → Добавить плагин**.
2. Вставьте URL:
   - с GitHub: `https://raw.githubusercontent.com/Aggasyas/lampa-arr/main/lampa_arr.js`
   - либо с локального Lampac: `http://192.168.1.20:9118/lampa_arr.js`
3. Перезапустите Lampa.

## Настройка (обязательно один раз)

Lampa → **Настройки → Radarr/Sonarr** — заполните:

| Поле | Значение по умолчанию |
|------|----------------------|
| Radarr URL | `http://192.168.1.20:7878` |
| Radarr API-ключ | *ваш ключ* (Radarr → Settings → General → API Key) |
| Radarr root folder | `/data/movies` |
| Sonarr URL | `http://192.168.1.20:8989` |
| Sonarr API-ключ | *ваш ключ* (Sonarr → Settings → General → API Key) |
| Sonarr root folder | `/data/tv` |

`root folder` должен совпадать с тем, что прописан в Radarr/Sonarr (Settings → Media Management → Root Folders). В этой сборке стека это `/media/movies` и `/media/tv`, что внутри контейнеров отображается как заданные пути.

## Требования

- Lampa открыта по **http** (не https), иначе браузер заблокирует запросы к http-адресам Radarr/Sonarr (mixed content). На Android TV APK это http — ОК.
- Radarr/Sonarr доступны с устройства, где запущена Lampa (та же LAN или VPN до домашней сети).
- В Prowlarr/Jackett настроены и синхронизированы индексеры — именно они дают раздачи для интерактивного поиска.

## API, на котором построен плагин

- Radarr/Sonarr API **v3**, авторизация заголовком `X-Api-Key`.
- Добавление: `POST /api/v3/movie` (tmdbId) / `POST /api/v3/series` (tvdbId, резолвится через `series/lookup?term=tmdb:<id>`).
- Интерактивный поиск: `GET /api/v3/release?movieId=` / `?seriesId=&seasonNumber=` → выбор → `POST /api/v3/release` с `{guid, indexerId}`.
