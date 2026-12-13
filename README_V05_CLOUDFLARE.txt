MELOVA REA FILM & SERIES — V05 UNIFIED
=====================================

OBJECTIF
Unifier dans un seul paquet l'atelier Film & Série, la préparation locale, le montage WebM navigateur et une passerelle Cloudflare Pages vers un fournisseur IA. Le Studio Clips historique reste séparé et conservé.

CONTENU
- index.html : application MELOVA héritée de V04 + console REA V05 intégrale.
- functions/health.js : diagnostic /health.
- functions/api/rea/[action].js : passerelle sécurisée vers le fournisseur REA.

PARCOURS LOCAL DISPONIBLE SANS FOURNISSEUR
1. Import TXT / MD / Fountain et analyse initiale du scénario.
2. Extraction indicative des personnages, scènes et dialogues.
3. Découpage initial et notes de réalisation.
4. Préparation des prompts et du dossier de production.
5. Import et association des images/vidéos aux scènes.
6. Import musique et narration.
7. Prévisualisation et export WebM navigateur avec les médias fournis.
8. Exports JSON, CSV et prompts.
9. Studio Clips classique conservé indépendamment.

CONSOLE V05 ET ROUTES FOURNISSEUR
POST /api/rea/analyze
POST /api/rea/characters
POST /api/rea/locations
POST /api/rea/storyboard
POST /api/rea/scene
POST /api/rea/voice
POST /api/rea/lipsync
POST /api/rea/subtitles
POST /api/rea/assemble
POST /api/rea/quality
GET  /api/rea/jobs (contrat fournisseur à implémenter si suivi de tâches)
GET  /health

Chaque POST reçoit un JSON de la forme :
{
  "project": { ... dossier de production ... },
  "stage": "characters",
  "settings": {
    "language": "Français",
    "visualStyle": "cinematic realistic",
    "resolution": "1080p"
  }
}

Le fournisseur doit retourner du JSON ou un média binaire. Réponse JSON recommandée :
{
  "ok": true,
  "status": "completed|processing",
  "message": "...",
  "jobId": "identifiant facultatif",
  "assets": [{ "type": "video|image|audio|subtitle", "url": "https://...", "scene": 1 }]
}

Pour les tâches longues, le fournisseur doit gérer sa file d'attente et renvoyer un jobId/status. La passerelle transmet la réponse mais n'invente pas le résultat et ne génère pas elle-même les médias.

CONFIGURATION CLOUDFLARE PAGES
1. Décompresser le ZIP.
2. Déployer le contenu du dossier à la racine d'un projet Cloudflare Pages.
3. Pour les Functions, utiliser un déploiement Pages via Git (recommandé) ou un mécanisme qui publie bien le dossier functions. Un simple hébergement statique ne suffit pas pour les routes serveur.
4. Dans Pages > Settings > Variables and Secrets, ajouter :
   - REA_PROVIDER_URL : URL HTTPS de base du serveur fournisseur (sans /api/rea final).
   - REA_PROVIDER_API_KEY : secret API du fournisseur.
5. Redéployer après ajout/modification des secrets.
6. Ouvrir /health. providerConfigured=true signifie seulement que les deux secrets existent, pas que les modèles fonctionnent.
7. Cliquer dans l'application sur « Vérifier Cloudflare et le fournisseur », puis tester une étape IA avant la chaîne complète.

IMPORTANT — LIMITES RÉELLES
- Aucun fournisseur IA, modèle vidéo, modèle vocal, clé API ou crédit externe n'est inclus dans ce ZIP.
- Pour obtenir des personnages générés, scènes vidéo, voix, lip-sync et assemblage IA réels, le serveur REA_PROVIDER_URL doit implémenter les routes listées et appeler les modèles choisis.
- Sans configuration fournisseur, les fonctions IA renvoient HTTP 503 clairement. Aucun faux rendu n'est présenté comme une génération réelle.
- Le montage WebM local est un montage simple à partir des médias importés, pas un moteur de génération cinématographique.
- La console V05 envoie les étapes dans l'ordre et conserve les réponses reçues. Elle ne garantit pas la réussite si le fournisseur ou ses modèles ne sont pas disponibles.
- Protéger les clés : ne jamais les inscrire dans index.html ni dans le ZIP.

TESTS AVANT MISE EN PRODUCTION
- Chrome Android et ordinateur : ouverture, import scénario, analyse et exports.
- /health : HTTP 200 et providerConfigured selon la configuration.
- Sans secrets : POST /api/rea/characters doit répondre 503 REA_PROVIDER_NOT_CONFIGURED.
- Avec secrets : vérifier chaque route individuellement avec un scénario de test court.
- Vérifier les URLs d'assets, lire les médias, contrôler le son, la continuité et le rendu final avant diffusion.
