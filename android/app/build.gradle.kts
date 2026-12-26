import java.util.Properties

plugins {
    id("com.android.application")
}

// The release key stays outside the repo (~/.config/monet-android). Its fingerprint is in the server's
// /.well-known/assetlinks.json: lose it and the app can no longer update itself, nor open full screen.
val releaseKeys = File(System.getProperty("user.home"), ".config/monet-android/keystore.properties")
    .takeIf { it.exists() }?.let { f -> Properties().apply { f.inputStream().use { load(it) } } }

android {
    namespace  = "dev.kaleve.monet"
    compileSdk = 36

    defaultConfig {
        applicationId = "dev.kaleve.monet"
        // One supported release, the current one: no version guards anywhere in the source.
        minSdk        = 36
        targetSdk     = 36
        versionCode   = 8
        versionName   = "0.8"
    }

    signingConfigs {
        if (releaseKeys != null) create("release") {
            storeFile     = File(releaseKeys.getProperty("storeFile"))
            storePassword = releaseKeys.getProperty("storePassword")
            keyAlias      = releaseKeys.getProperty("keyAlias")
            keyPassword   = releaseKeys.getProperty("keyPassword")
        }
    }

    buildTypes {
        release {
            signingConfig = signingConfigs.findByName("release")
            isMinifyEnabled   = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }

    dependenciesInfo {
        includeInApk    = false
        includeInBundle = false
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_21
        targetCompatibility = JavaVersion.VERSION_21
    }
    sourceSets["main"].java.srcDir("src/main/kotlin")
    sourceSets["test"].java.srcDir("src/test/kotlin")
}

// The app uses the platform and Kotlin's standard library (which AGP adds itself), nothing else.
dependencies {
    testImplementation("junit:junit:4.13.2")
}

kotlin {
    jvmToolchain(21)
}
