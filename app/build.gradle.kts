import java.util.Properties

plugins {
    id("com.android.application")
}

// Signing (README, "Signing key"):
// - The hotel's own release key, never committed: keystore.properties in the project folder (storeFile, storePassword, keyAlias,
//   keyPassword), or the environment variables LAMORA_KEYSTORE, LAMORA_KEYSTORE_PASSWORD, LAMORA_KEY_ALIAS, LAMORA_KEY_PASSWORD.
// - Otherwise the TEST key in app/signing/. Every build made with it (on GitHub, in Android Studio, on any laptop) has the same
//   signature, so a newer test APK installs over an older one with "adb install -r". It is public to everyone with the repository:
//   never put an APK signed with it on guest TVs.
val hotelKey = Properties().apply {
    rootProject.file("keystore.properties").takeIf { it.exists() }?.inputStream()?.use { load(it) }
    mapOf("storeFile" to "LAMORA_KEYSTORE", "storePassword" to "LAMORA_KEYSTORE_PASSWORD", "keyAlias" to "LAMORA_KEY_ALIAS", "keyPassword" to "LAMORA_KEY_PASSWORD")
        .forEach { (k, env) -> System.getenv(env)?.takeIf { it.isNotBlank() }?.let { setProperty(k, it) } }
}
val hasHotelKey = listOf("storeFile", "storePassword", "keyAlias", "keyPassword").all { !hotelKey.getProperty(it).isNullOrBlank() }

android {
    namespace = "com.lamorasagan.tv"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.lamorasagan.tv"
        minSdk = 26                    // Android 8.0; the page needs System WebView 84+ (see README)
        targetSdk = 34
        versionCode = 5
        versionName = "1.4"
    }

    signingConfigs {
        create("test") {
            storeFile = file("signing/lamora-test.jks")
            storePassword = "lamora-test"
            keyAlias = "lamora-test"
            keyPassword = "lamora-test"
        }
        if (hasHotelKey) create("hotel") {
            storeFile = rootProject.file(hotelKey.getProperty("storeFile"))
            storePassword = hotelKey.getProperty("storePassword")
            keyAlias = hotelKey.getProperty("keyAlias")
            keyPassword = hotelKey.getProperty("keyPassword")
        }
    }

    buildTypes {
        debug {
            signingConfig = signingConfigs.getByName("test")
        }
        release {
            // Small APK: R8 strips unused code, resource shrinking drops unused resources.
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            // Keep using the SAME key for every update: adb install -r fails if the signature changes.
            signingConfig = signingConfigs.getByName(if (hasHotelKey) "hotel" else "test")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

if (!hasHotelKey) logger.warn("Lamora TV: the release APK is signed with the TEST key (app/signing/). Fine for testing; " +
    "make the hotel's own key before installing on guest TVs (README, \"Signing key\").")
