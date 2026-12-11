# Playlist anti-spoiler

Cette extension Canvas sert l'interface locale `app.html` et son API locale
depuis `extension.mjs`. Elle récupère les setlists par MBID auprès de setlist.fm,
permet de choisir les versions du catalogue Spotify et crée une nouvelle
playlist Spotify **privée** après confirmation explicite.
Pour un seul concert sélectionné (mode exact ou agrégé à un concert), le nom
proposé reprend l'artiste, le lieu avec son pays et la date du concert, selon
les informations disponibles. En mode multi-concert, le nom reste
`Waiting for <artiste>`. Le champ **Playlist name** permet de le modifier ;
changer de concert ou recommencer réinitialise cette proposition.
Le nom final doit contenir de 1 à 100 caractères, suffixe compris.
À la confirmation, l'option facultative **Add today's date** ajoute la date
locale du jour au format `YYYYMMDD` au nom d'une nouvelle playlist uniquement.
Cette date du jour est distincte de la date du concert proposée dans le nom.
**Start a new preparation** remet la préparation à zéro sans écriture Spotify
et conserve la connexion existante.

L'artiste est recherché par son nom sur setlist.fm, puis choisi dans la liste
des correspondances : son identifiant MusicBrainz est récupéré automatiquement.
Si les résultats sont nombreux, préciser le nom pour affiner la recherche.

Le champ **Number of concerts** permet de choisir entre 1 et 25 concerts
(5 par défaut). La source retient jusqu'au nombre choisi de concerts renseignés
sur les douze derniers mois, en privilégiant la tournée la plus récente
lorsqu'elle comporte suffisamment de concerts.
Le mode **Multiple-concert playlist** conserve ce comportement : les titres
sont dédoublonnés et présentés sans ordre de concert, puis classés par album.
Le mode **Exact concert setlist** utilise ce même champ pour charger jusqu'à
25 concerts récents parmi lesquels en choisir un. Il conserve l'ordre des sets
et des rappels ainsi que chaque occurrence répétée; les titres ne sont alors
jamais dédoublonnés ni triés. Chaque entrée peut être cochée ou décochée, y
compris un titre sans résultat Spotify. Seules les entrées cochées doivent
avoir une correspondance Spotify avant de continuer; au moins un titre
doit être retenu. L'ordre des entrées conservées reste celui du concert.
Si une setlist contient
plus de 1 000 entrées éligibles, elle ne peut pas être enregistrée dans une
seule playlist.
Chaque concert retenu comporte un lien vers setlist.fm ; l'ouvrir peut révéler
l'ordre du concert.
En mode agrégé, si la tournée la plus récente ne comporte pas assez de concerts,
les concerts renseignés les plus récents sont utilisés. Si le nombre de choix
est inférieur au nombre demandé en mode agrégé, l'interface demande l'accord
de l'utilisateur avant d'élargir la recherche ou de continuer avec une
couverture incomplète.
Les correspondances proposées doivent être vérifiées : le catalogue ne permet
pas de garantir automatiquement qu'il s'agit de la version studio d'origine.
La proposition unique, ou celle apparaissant dans le plus grand nombre de
recherches de la préparation, est présélectionnée. En cas d'égalité, la première
proposition Spotify est retenue. Les choix manuels sont conservés et les titres
sans résultat sont mis en évidence ; une erreur de recherche reste distincte.
Le menu de sélection affiche les pochettes Spotify disponibles pour chaque version.
Pour une reprise, la recherche utilise l'artiste d'origine indiqué par setlist.fm
ou uniquement le titre si cet artiste est absent ou ambigu.
Chaque titre peut être corrigé dans la sélection et relancé sur Spotify sans
modifier son nom dans la setlist d'origine : cliquer sur le titre révèle le
champ et sa loupe de recherche. Le champ est directement visible pour un titre
sans résultat, dans les deux modes. Échap annule l'édition ; une recherche réussie
replie le champ, tandis qu'une absence de résultat le laisse ouvert.
La recherche conserve le choix coché/décoché de chaque entrée.
Si une recherche reste vide, un article anglais initial (`The`, `A`, `An`)
est retiré pour un second essai. Seuls les résultats dont le titre et, lorsqu'il
est connu, l'artiste correspondent après normalisation sont conservés.
## Configuration

- Définir `SETLISTFM_API_KEY` dans l'environnement utilisateur. Copilot demande
  l'autorisation de transmettre cette variable à l'extension.
- Définir `SPOTIFY_CLIENT_ID` dans l'environnement utilisateur. Aucun Client
  Secret n'est utilisé : la connexion utilise OAuth Authorization Code avec PKCE.
- Dans le Spotify Developer Dashboard, ajouter exactement
  `http://127.0.0.1:43821/callback` comme Redirect URI.
- Recharger Copilot après avoir modifié les variables d'environnement.

La connexion Spotify utilise la portée `playlist-modify-private`, qui autorise
la création et la modification de playlists privées, même si cette extension
ne crée que de nouvelles playlists. Les jetons restent en
mémoire dans le processus local de l'extension et sont supprimés à sa fermeture.
Le serveur ne se lie qu'à `127.0.0.1`. L'action Copilot ne retourne aucun titre,
résultat Spotify, URI, jeton ni ordre de concert; ces données restent dans le
Canvas et le processus local. L'aperçu agrégé est trié par album; l'aperçu exact
conserve l'ordre des sets et des rappels.
Les requêtes de modification de l'API locale exigent une origine identique à
celle du Canvas et un corps JSON. Une écriture Spotify interrompue peut laisser
une playlist vide ou incomplète; l'interface invite à la vérifier avant
de réessayer.

`prototypes/anti-spoiler-flow.html` reste la maquette statique de présentation;
le Canvas de l'extension utilise l'interface fonctionnelle `app.html`.

Les routes de l'API, la validation et le client Spotify sont dans
`concert-core.mjs`, partagé avec l'application web autonome (`web/server.mjs`,
voir le README racine). `extension.mjs` n'en est que l'hôte Copilot : un seul
utilisateur local, rappel OAuth en boucle locale et aucune exigence de
connexion Spotify avant la recherche setlist.fm.

Les tests ciblés s'exécutent depuis la racine du dépôt avec Node.js :
`node --test "tests/*.test.mjs"`.
