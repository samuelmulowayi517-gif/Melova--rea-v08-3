MELOVA REA FILM & SERIES — V08 INTEGRAL CLOUDFLARE
=================================================

CONTENU
- index.html : application MELOVA d'origine conservée + console unifiée V08.
- functions/health.js : diagnostic de la passerelle.
- functions/api/rea/[action].js : proxy serveur sécurisé vers le fournisseur IA.

LES QUATRE GÉNÉRATIONS RÉUNIES
V05 Préproduction : import scénario, extraction indicative des scènes/personnages/lieux, plans, prompts et storyboard éditable.
V06 Production : routes fournisseur pour personnages, décors, storyboard, vidéo, animation 2D/3D, voix, lip-sync, doublage et sous-titres.
V07 Postproduction : bibliothèque média locale, pistes vidéo/audio/voix/effets/titres, timeline simple et export EDL JSON.
V08 Livraison : orchestration séquentielle, diagnostic, assemblage, rendu serveur, contrôle qualité, dossier de projet JSON.

ROUTES FOURNISSEUR ATTENDUES
POST /api/rea/analyze
POST /api/rea/characters
POST /api/rea/locations
POST /api/rea/storyboard
POST /api/rea/scene
POST /api/rea/animation
POST /api/rea/voice
POST /api/rea/lipsync
POST /api/rea/dubbing
POST /api/rea/subtitles
POST /api/rea/music
POST /api/rea/effects
POST /api/rea/assemble
POST /api/rea/render
POST /api/rea/quality
GET  /api/rea/jobs (si le fournisseur gère une file de tâches)
GET  /health

CONFIGURATION CLOUDFLARE PAGES
1. Décompresser le ZIP.
2. Déployer le contenu à la racine du projet Pages, via Git pour publier le dossier functions.
3. Pages > Settings > Variables and Secrets :
   REA_PROVIDER_URL = URL HTTPS de base du serveur REA (sans /api/rea).
   REA_PROVIDER_API_KEY = secret Bearer du fournisseur.
4. Redéployer, ouvrir /health et tester chaque route séparément.
5. Le serveur fournisseur doit implémenter les routes et appeler les modèles réellement choisis.

CONTRAT DE RÉPONSE RECOMMANDÉ
JSON : {"ok":true,"status":"completed|processing","jobId":"...","assets":[{"type":"video|image|audio|subtitle","url":"https://...","scene":1}]}
Le client reconnaît aussi outputs[].url. Pour les traitements longs, le fournisseur doit gérer ses jobs et fournir un statut.

LIMITES ET TRANSPARENCE
- Aucun modèle propriétaire, crédit IA, clé API, stockage cloud ou GPU n'est inclus dans le ZIP.
- Les opérations IA et le rendu final ne deviennent réels qu'après connexion d'un fournisseur qui implémente les routes ci-dessus. Sans configuration, les appels renvoient 503; aucune génération fictive n'est affichée.
- L'analyse locale du scénario est heuristique et doit être relue.
- La timeline navigateur prépare un EDL; elle ne prétend pas encoder un film multipiste final. Le rendu final doit être produit par la route serveur /render.
- Les médias locaux ne sont pas intégrés au JSON exporté : conserver les fichiers séparément ou les téléverser vers un stockage externe et utiliser des URLs.
- Le Studio Clips historique et les fonctions MELOVA préexistantes sont conservés dans index.html.

TESTS CONSEILLÉS
1. Chrome Android et ordinateur : ouvrir, importer scénario, analyser, modifier bible et plans.
2. Importer images/vidéos/audio, créer des clips sur la timeline, exporter EDL et JSON.
3. Sans secrets : /health doit indiquer providerConfigured=false et les routes IA doivent répondre 503.
4. Avec fournisseur : tester une par une les 15 routes, vérifier URL et contenu des assets, puis assembler/rendre et contrôler le fichier final.


MISE A JOUR V08.1 — ECRIRE UN SCENARIO
- Le bouton « Ecrire un scénario » ouvre un éditeur intégré.
- Le bouton « Importer un scénario » conserve l’import TXT/MD/Fountain/FDX et charge le texte dans le même éditeur.
- « Enregistrer le brouillon » conserve le texte dans le stockage local du navigateur sur cet appareil.
- « Analyser le scénario » lance l’analyse REA existante.
