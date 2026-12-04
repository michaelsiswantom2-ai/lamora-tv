"""Builds tiny stand-in apps that carry the real package names of the streaming apps the Home tiles open (Netflix, Spotify, Prime Video,
YouTube), so verify_tv_emulator.py can check on an Android TV emulator that each tile really starts its app. Each stand-in is one empty
screen (android.app.Activity, no code of its own) registered for the TV app list. For tests only; signed with the TEST key.
Needs the Android SDK (ANDROID_HOME with build-tools and a platform). Usage: make_stub_apps.py <out dir>"""
import glob, os, subprocess, sys, tempfile

APPS = {"com.netflix.ninja": "Netflix", "com.spotify.tv.android": "Spotify",
        "com.amazon.amazonvideo.livingroom": "Prime Video", "com.google.android.youtube.tv": "YouTube"}
out = os.path.abspath(sys.argv[1]); os.makedirs(out, exist_ok=True)
proj = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sdk = os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT")
ver = lambda p: [int(x) if x.isdigit() else 0 for x in os.path.basename(os.path.dirname(p)).replace("android-", "").split(".")]
bt = sorted(glob.glob(os.path.join(sdk, "build-tools", "*", "aapt2")), key=ver)[-1]
tools = os.path.dirname(bt)
jar = sorted(glob.glob(os.path.join(sdk, "platforms", "android-*", "android.jar")), key=ver)[-1]

def run(*a):
    r = subprocess.run(list(a), capture_output=True, text=True)
    if r.returncode: sys.exit(f"{' '.join(a)}\n{r.stdout}{r.stderr}")

for pkg, label in APPS.items():
    d = tempfile.mkdtemp()
    open(os.path.join(d, "AndroidManifest.xml"), "w").write(f"""<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="{pkg}" android:versionCode="1" android:versionName="test-stand-in">
  <uses-sdk android:minSdkVersion="21" android:targetSdkVersion="29" />
  <uses-feature android:name="android.software.leanback" android:required="false" />
  <uses-feature android:name="android.hardware.touchscreen" android:required="false" />
  <application android:label="{label} (test stand-in)" android:hasCode="false">
    <activity android:name="android.app.Activity" android:exported="true">
      <intent-filter>
        <action android:name="android.intent.action.MAIN" />
        <category android:name="android.intent.category.LEANBACK_LAUNCHER" />
        <category android:name="android.intent.category.LAUNCHER" />
      </intent-filter>
    </activity>
  </application>
</manifest>
""")
    raw, aligned, final = (os.path.join(d, n) for n in ("raw.apk", "aligned.apk", f"{pkg}.apk"))
    run(bt, "link", "--manifest", os.path.join(d, "AndroidManifest.xml"), "-I", jar, "-o", raw)
    run(os.path.join(tools, "zipalign"), "-p", "-f", "4", raw, aligned)
    run(os.path.join(tools, "apksigner"), "sign", "--ks", os.path.join(proj, "app/signing/lamora-test.jks"), "--ks-pass", "pass:lamora-test",
        "--key-pass", "pass:lamora-test", "--ks-key-alias", "lamora-test", "--out", os.path.join(out, f"{pkg}.apk"), aligned)
    print(f"{label}: {os.path.join(out, pkg + '.apk')}")
