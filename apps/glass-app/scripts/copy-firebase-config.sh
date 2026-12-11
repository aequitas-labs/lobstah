set -eu

case "$CONFIGURATION" in
    Debug) config_name=GoogleService-Info.debug.plist ;;
    Release) config_name=GoogleService-Info.plist ;;
    *) exit 1 ;;
esac

source_plist="$SRCROOT/Firebase/$config_name"
target_plist="$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH/GoogleService-Info.plist"
if [ -f "$source_plist" ]; then
    bundle_id=$(/usr/libexec/PlistBuddy -c 'Print BUNDLE_ID' "$source_plist")
    if [ "$bundle_id" != "$PRODUCT_BUNDLE_IDENTIFIER" ]; then
        echo "error: Firebase configuration does not match $PRODUCT_BUNDLE_IDENTIFIER" >&2
        exit 1
    fi
    mkdir -p "$(dirname "$target_plist")"
    cp "$source_plist" "$target_plist"
else
    rm -f "$target_plist"
fi
