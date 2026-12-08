plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// The app ships the same single-file web app that GitHub Pages serves (repo root), bundled
// inside the APK so it works offline and never talks to a server.
val webSrc = rootDir.parentFile
val webOut = layout.buildDirectory.dir("generated/www-assets")
val copyWebApp by tasks.registering(Copy::class) {
    from(webSrc) {
        include("index.html", "privacy-policy.html", "manifest.json", "icon-180.png", "icon-512.png")
    }
    into(webOut.map { it.dir("www") })
}

android {
    namespace = "com.dsolovyo.aifinancialhub"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.dsolovyo.aifinancialhub"
        minSdk = 26
        targetSdk = 36  // Google Play: new apps must target Android 16 (API 36) since 2026-08-31
        // CI passes -PciVersionCode / -PciVersionName so every build installs as an update.
        versionCode = (project.findProperty("ciVersionCode") as String?)?.toIntOrNull() ?: 1
        versionName = (project.findProperty("ciVersionName") as String?) ?: "3.6.0"
    }

    sourceSets["main"].assets.srcDir(webOut)

    // Upload key comes only from GitHub Actions secrets (never stored in the repo).
    // Google Play App Signing holds the real app-signing key.
    val keystorePath = System.getenv("ANDROID_KEYSTORE_FILE")
    val hasPermanentKey = !keystorePath.isNullOrBlank() && file(keystorePath).exists()
    signingConfigs {
        if (hasPermanentKey) {
            create("permanent") {
                storeFile = file(keystorePath!!)
                storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("ANDROID_KEY_ALIAS")
                keyPassword = System.getenv("ANDROID_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        debug {
            if (hasPermanentKey) signingConfig = signingConfigs.getByName("permanent")
        }
        release {
            if (hasPermanentKey) signingConfig = signingConfigs.getByName("permanent")
            isMinifyEnabled = false
        }
    }

    buildFeatures { buildConfig = true }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

tasks.named("preBuild") { dependsOn(copyWebApp) }

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("com.android.billingclient:billing-ktx:8.3.0")
}
