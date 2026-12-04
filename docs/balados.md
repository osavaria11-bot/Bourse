# Balados SAVY

L’onglet Accueil → Balados présente les huit émissions suivies, avec le dernier épisode vérifié pour chacune, sa date, un résumé en français et des liens vers l’écoute et la source. La vérification quotidienne commence à 8 h (America/Toronto). La publication est visible après le déploiement Pages. Les jours sans émission, la date de l’épisode ne change pas.

Le fichier public `data/podcast-briefings.json` est la seule sortie de l’actualisation quotidienne. Il conserve la version de schéma, l’heure effective de vérification, puis les huit chaînes dans leur ordre fixe. Chaque entrée distingue :
- `new` : nouvel épisode vérifié;
- `unchanged` : dernier épisode conservé, pas de nouvelle parution confirmée;
- `unavailable` : vérification impossible, dernier épisode sourcé conservé s’il existe.

La provenance de chaque résumé est obligatoire : `transcript` pour une transcription lue, `excerpts` pour des extraits, `notes` pour les notes de l’éditeur ou `headlines` pour des manchettes recoupées. Une transcription complète non accessible n’est jamais présentée comme lue. Ne publier que des résumés originaux, pas les transcriptions ou de liens privés. Ne pas modifier le contenu des autres onglets lors d’une actualisation.

**All-In** suit le flux principal de l’émission après l’ajout de l’entretien avec George Kurtz du 24 novembre 2026. Les clips, republications et bandes-annonces ne remplacent pas un épisode complet.

**Bloomberg Daybreak: US Edition** est la huitième ligne. Le flux officiel Omny sert à sélectionner l’édition régulière du matin disponible à la coupure, sans remplacer celle-ci par une reprise ou une réaction express.
