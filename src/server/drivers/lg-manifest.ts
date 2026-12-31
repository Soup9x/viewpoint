/**
 * How an app introduces itself to an LG TV. This is the test identity that open-source
 * LG clients share, including the one in Home Assistant (aiowebostv, Apache-2.0). The
 * signature covers `signed` as written, so don't change its values.
 */
const signed = {
  "appId": "com.lge.test",
  "created": "20140509",
  "localizedAppNames": {
    "": "LG Remote App",
    "ko-KR": "리모컨 앱",
    "zxx-XX": "ЛГ Rэмotэ AПП"
  },
  "localizedVendorNames": {
    "": "LG Electronics"
  },
  "permissions": [
    "TEST_SECURE",
    "CONTROL_INPUT_TEXT",
    "CONTROL_MOUSE_AND_KEYBOARD",
    "READ_INSTALLED_APPS",
    "READ_LGE_SDX",
    "READ_NOTIFICATIONS",
    "SEARCH",
    "WRITE_SETTINGS",
    "WRITE_NOTIFICATION_ALERT",
    "CONTROL_POWER",
    "READ_CURRENT_CHANNEL",
    "READ_RUNNING_APPS",
    "READ_UPDATE_INFO",
    "UPDATE_FROM_REMOTE_APP",
    "READ_LGE_TV_INPUT_EVENTS",
    "READ_TV_CURRENT_TIME"
  ],
  "serial": "2f930e2d2cfe083771f68e4fe7bb07",
  "vendorId": "com.lge"
};

const signature =
  'eyJhbGdvcml0aG0iOiJSU0EtU0hBMjU2Iiwia2V5SWQiOiJ0ZXN0LXNpZ25pbmctY2VydCIsInNpZ25hdHVyZVZlcnNpb24i' +
  'OjF9.hrVRgjCwXVvE2OOSpDZ58hR+59aFNwYDyjQgKk3auukd7pcegmE2CzPCa0bJ0ZsRAcKkCTJrWo5iDzNhMBWRyaMOv5z' +
  'WSrthlf7G128qvIlpMT0YNY+n/FaOHE73uLrS/g7swl3/qH/BGFG2Hu4RlL48eb3lLKqTt2xKHdCs6Cd4RMfJPYnzgvI4BNr' +
  'FUKsjkcu+WD4OO2A27Pq1n50cMchmcaXadJhGrOqH5YmHdOCj5NSHzJYrsW0HPlpuAx/ECMeIZYDh6RMqaFM2DXzdKX9Nmmy' +
  'qzJ3o/0lkk/N97gfVRLW5hA29yeAwaCViZNCP8iC9aO0q9fQojoa7NQnAtw==';

const permissions = [
  'LAUNCH', 'CONTROL_POWER', 'CONTROL_TV_SCREEN', 'CONTROL_INPUT_TV', 'READ_APP_STATUS', 'READ_INPUT_DEVICE_LIST',
  'READ_NETWORK_STATE', 'READ_RUNNING_APPS', 'READ_POWER_STATE', 'READ_SETTINGS',
];

/** Newer LG software refuses the sample signature, and older software needs it, so there are two versions. */
export const manifest = (withSignature: boolean) =>
  withSignature
    ? { manifestVersion: 1, appVersion: '1.1', signed, permissions, signatures: [{ signatureVersion: 1, signature }] }
    : { manifestVersion: 1, appVersion: '1.1', permissions };
