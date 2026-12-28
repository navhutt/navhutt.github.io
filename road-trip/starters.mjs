// Two routes to start from. Both begin in Montgomery, a stand-in: the owner sets the real start in the app, never here.
const stop = (id, name, kind, lat, lon, ft) => ({ id, name, kind, lat, lon, ft, reached: '' });

export const STARTERS = [
  {
    name: 'Colorado',
    about: 'Memphis, Oklahoma City, Amarillo, then up over Raton Pass',
    stops: [
      stop('start', 'Montgomery, AL', 'start', 32.367, -86.3, 240),
      stop('birmingham', 'Birmingham, AL', 'fuel', 33.521, -86.802, 615),
      stop('tupelo', 'Tupelo, MS', 'stop', 34.258, -88.703, 280),
      stop('memphis', 'Memphis, TN', 'camp', 35.149, -90.049, 340),
      stop('little-rock', 'Little Rock, AR', 'fuel', 34.746, -92.29, 335),
      stop('fort-smith', 'Fort Smith, AR', 'stop', 35.386, -94.398, 460),
      stop('oklahoma-city', 'Oklahoma City, OK', 'camp', 35.468, -97.516, 1200),
      stop('amarillo', 'Amarillo, TX', 'camp', 35.222, -101.831, 3660),
      stop('clayton', 'Clayton, NM', 'fuel', 36.452, -103.184, 5055),
      stop('raton-pass', 'Raton Pass', 'sight', 36.991, -104.487, 7834),
      stop('pueblo', 'Pueblo, CO', 'stop', 38.254, -104.609, 4690),
      stop('colorado-springs', 'Colorado Springs, CO', 'end', 38.834, -104.821, 6035),
    ],
  },
  {
    name: 'West with the dogs',
    about: 'The low southern route, through Texas and New Mexico to Arizona',
    stops: [
      stop('start', 'Montgomery, AL', 'start', 32.367, -86.3, 240),
      stop('meridian', 'Meridian, MS', 'stop', 32.364, -88.704, 340),
      stop('jackson', 'Jackson, MS', 'fuel', 32.299, -90.185, 330),
      stop('shreveport', 'Shreveport, LA', 'camp', 32.525, -93.75, 190),
      stop('fort-worth', 'Fort Worth, TX', 'fuel', 32.755, -97.331, 650),
      stop('abilene', 'Abilene, TX', 'camp', 32.449, -99.733, 1720),
      stop('carlsbad', 'Carlsbad, NM', 'camp', 32.421, -104.229, 3120),
      stop('las-cruces', 'Las Cruces, NM', 'fuel', 32.312, -106.778, 3900),
      stop('tucson', 'Tucson, AZ', 'camp', 32.222, -110.975, 2390),
      stop('quartzsite', 'Quartzsite, AZ', 'end', 33.664, -114.23, 880),
    ],
  },
];

export const fromStarter = (starter, id) => ({
  id,
  name: starter.name,
  rig: '',
  leave: '',
  dogs: [],
  stops: structuredClone(starter.stops),
});
