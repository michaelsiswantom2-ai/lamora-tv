plugins {
    id("com.android.application")
}

android {
    namespace = "com.lamorasagan.tv"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.lamorasagan.tv"
        minSdk = 26                    // Android 8.0; the page needs System WebView 84+ (see README)
        targetSdk = 34
        versionCode = 4
        versionName = "1.3"
    }

    buildTypes {
        release {
            // Small APK: R8 strips unused code, resource shrinking drops unused resources.
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            // Sideloaded over adb, so the debug key is fine. Keep using the SAME key for every update:
            // adb install -r fails if the signature changes.
            signingConfig = signingConfigs.getByName("debug")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}
