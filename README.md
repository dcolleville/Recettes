# Recettes

Application web installable (PWA) de carnet de recettes partagé, sur téléphone (Android et iPhone) comme sur ordinateur.

- Chaque personne a son profil (prénom et couleur) et son carnet de recettes
- Une nouvelle recette est **privée** : seul son auteur la voit
- On choisit les recettes à **publier** (une par une, ou en sélectionnant plusieurs d'un coup) : elles rejoignent le carnet public de son profil, visible par tout le monde
- On voit les recettes publiques de tout le monde, filtrables par personne, et on peut les **copier** dans son carnet (la copie est privée et modifiable)
- Fiche recette : photo, portions, temps de préparation et de cuisson, étiquettes, ingrédients (avec parties), étapes, notes, source
- Portions ajustables : les quantités se recalculent
- Mode cuisine : une étape à la fois en grand, minuteurs détectés dans le texte (« cuire 10 min »), écran maintenu allumé
- Planning des repas de la semaine et liste de courses, privés
- Import de ses recettes **Bergamot** (avec photos, étiquettes, favoris), et import d'une recette par copier-coller de son texte
- Recherche, étiquettes, favoris, tri
- Connexion Google facultative ; fonctionne hors ligne

Les données sont stockées dans Firebase (Firestore) et le site est publié sur GitHub Pages. Les photos sont réduites sur le téléphone puis stockées dans Firestore : Firebase Storage n'est pas utilisé, le forfait gratuit (Spark) suffit.

## Mise en place (une seule fois)

### 1. Créer le projet Firebase

Ce projet est **distinct de celui de Courses**.

1. Va sur https://console.firebase.google.com et clique sur **Créer un projet** (nom suggéré : `recettes` ; Google Analytics n'est pas nécessaire)
2. Dans **Créer > Authentication > Commencer**, active deux fournisseurs :
   - **Anonyme**
   - **Google** (choisis une adresse e-mail d'assistance)
3. Dans **Authentication > Paramètres > Domaines autorisés**, ajoute `dcolleville.github.io`
4. Dans **Créer > Firestore Database > Créer une base de données** :
   - emplacement : `eur3 (europe-west)` ou `europe-west9 (Paris)`
   - démarre en **mode production**
5. Dans **Firestore Database > Règles**, remplace tout par le contenu du fichier `firestore.rules`, puis **Publier**
6. Dans **Paramètres du projet (roue dentée) > Général > Vos applications**, clique sur l'icône **Web `</>`**, donne un nom, ne coche pas Hosting, puis copie l'objet `firebaseConfig` affiché
7. Colle ces valeurs dans `js/firebase-config.js` à la place des `A_REMPLACER` (garde la ligne `export const firebaseConfig = { … };`, sans `import` ni `initializeApp`)

Ces valeurs ne sont pas secrètes : elles identifient le projet. Ce sont les règles Firestore qui protègent les données.

### 2. Publier sur GitHub Pages

Dans le dépôt GitHub : **Settings > Pages > Build and deployment** :
- Source : **Deploy from a branch**
- Branch : **main**, dossier **/ (root)**

L'appli est en ligne au bout d'une minute à l'adresse `https://dcolleville.github.io/Recettes/`.

## Installer l'appli sur un téléphone

- **iPhone (Safari obligatoirement)** : ouvrir l'adresse, bouton **Partager** > **Sur l'écran d'accueil**, puis ouvrir l'appli depuis son icône
- **Android (Chrome)** : ouvrir l'adresse, puis toucher **Installer** dans le bandeau (ou menu ⋮ > Ajouter à l'écran d'accueil)

Sur iPhone, l'appli installée ne partage pas ses données avec Safari : il faut saisir son prénom (ou se connecter avec Google) depuis l'appli installée.

## Importer ses recettes depuis Bergamot

Chaque personne peut récupérer ses propres recettes Bergamot :

1. Sur un ordinateur, va sur https://dashboard.bergamot.app et connecte-toi
2. Ouvre chaque recette et copie son lien de partage (`https://dashboard.bergamot.app/shared/…`)
3. Dans Recettes, touche **⇩** puis **Depuis Bergamot**, colle tous les liens (un par ligne) et touche **Récupérer**
4. Bergamot ne fournit que des numéros d'étiquettes : l'appli montre des recettes qui portent chaque numéro, tu lui donnes un nom (« plat », « dessert »…). Tes réponses sont retenues pour les imports suivants
5. Touche **Importer** : les recettes arrivent dans « Mes recettes », en privé, avec photo, ingrédients, étapes, temps, portions, source, notes et favoris

Un lien déjà importé est ignoré : on peut recoller toute la liste après avoir ajouté de nouvelles recettes dans Bergamot.

## Bon à savoir

- Sans connexion Google, le compte est lié au téléphone : effacer les données du navigateur ou changer de téléphone fait perdre les recettes privées, le planning et la liste de courses. Se connecter avec Google sur chaque appareil évite ça, et permet de retrouver son carnet sur le téléphone et l'ordinateur
- Toute personne qui ouvre l'adresse de l'appli peut lire les recettes **publiques**. Les recettes privées, le planning et les courses ne sont lisibles que par leur auteur
- Seul l'auteur d'une recette peut la modifier, la publier, la rendre privée ou la supprimer
- Une copie garde un lien vers la photo d'origine : si l'auteur supprime ou change sa photo, la copie garde sa vignette
- L'offre gratuite de Firebase (plan Spark) couvre très largement un usage familial (1 Go de stockage, environ 3 000 photos)

## Mise à jour de l'appli

Après une modification, incrémenter `VERSION` dans `sw.js` pour que les téléphones récupèrent la nouvelle version.

## Fichiers

| Fichier | Rôle |
|---|---|
| `index.html` | Structure de la page |
| `css/style.css` | Apparence (thème clair et sombre automatiques) |
| `js/app.js` | Logique de l'appli et synchronisation Firebase |
| `js/firebase-config.js` | Identifiants du projet Firebase |
| `firestore.rules` | Règles de sécurité à copier dans la console Firebase |
| `sw.js`, `manifest.webmanifest`, `icons/` | Installation sur l'écran d'accueil et fonctionnement hors ligne |
