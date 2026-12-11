const { findPlace } = require('./places');

const categories = [
  'Food & Service', 'Retail', 'Delivery', 'Home Services',
  'Admin & Office', 'Events', 'Skilled Trades', 'Other'
];

const locations = ['City of Mati'];

const education = [
  'No formal education completed', 'Elementary', 'Junior High School', 'Senior High School', 'High School',
  'Vocational / Technical', 'College', 'Postgraduate', 'Other'
];

const sampleJobs = [
  {
    employer: 'Pujada Bay Coffee House', title: 'Part-time Barista', category: 'Food & Service',
    payType: 'daily', pay: 750, schedule: 'Friday to Sunday, 7 AM to 3 PM',
    place: 'Mati Public Market',
    description: 'Prepare espresso drinks, take orders, and keep the counter tidy at a café near Mati Public Market in Barangay Central. Training is included.'
  },
  {
    employer: 'Mati Thread Studio', title: 'Weekend Store Assistant', category: 'Retail',
    payType: 'daily', pay: 700, schedule: 'Saturday and Sunday, 10 AM to 6 PM',
    place: 'Central',
    description: 'Help customers find sizes, arrange restocks, and prepare online pickups at a clothing shop in Barangay Central. Bring comfortable shoes for working on the shop floor.'
  },
  {
    employer: 'Pujada Weekend Events', title: 'Event Setup Crew', category: 'Events',
    payType: 'package', pay: 1800, schedule: 'Saturday, 2 PM to 9 PM',
    place: 'Pujada Bay — Mati Park and Baywalk', precision: 'pin',
    description: 'Meet at Mati Park and Baywalk on the Pujada Bay waterfront in Barangay Central. Set up chairs and registration tables for a community market. The flat rate covers setup and teardown.'
  },
  {
    employer: 'Mati Neighborhood Pantry', title: 'Neighborhood Delivery Rider', category: 'Delivery',
    payType: 'daily', pay: 900, schedule: 'Monday to Friday, 9 AM to 5 PM',
    place: 'Central',
    description: 'Pick up grocery orders in Barangay Central and deliver them to nearby households. A smartphone and your own bike or motorcycle are required. Routes are provided each morning.'
  },
  {
    employer: 'Dahican Home Care', title: 'Apartment Cleaning Assistant', category: 'Home Services',
    payType: 'package', pay: 1400, schedule: 'One weekday morning, about 4 hours',
    place: 'Dahican',
    description: 'Clean a two-bedroom apartment in Barangay Dahican with a team lead. Supplies are provided on site. Confirm the apartment address, day, and tasks before starting.'
  },
  {
    employer: 'Mati Print Studio', title: 'Office and Filing Assistant', category: 'Admin & Office',
    payType: 'daily', pay: 800, schedule: 'Tuesday and Thursday, 9 AM to 4 PM',
    place: 'Central',
    description: 'Organize delivery receipts, label job folders, and update a simple spreadsheet at a print studio in Barangay Central. Basic spreadsheet skills are enough.'
  },
  {
    employer: 'Sikap Furniture Repair', title: 'Furniture Repair Helper', category: 'Skilled Trades',
    payType: 'daily', pay: 850, schedule: 'Monday to Wednesday, 8 AM to 4 PM',
    place: 'Matiao',
    description: 'Help sand wooden chairs and move finished pieces around a workshop in Barangay Matiao. Tools and protective equipment are provided. Prior workshop experience is welcome.'
  },
  {
    employer: 'Mati Community Hub', title: 'Community Garden Assistant', category: 'Other',
    payType: 'daily', pay: 650, schedule: 'Saturday, 7 AM to 12 PM',
    place: 'Central',
    description: 'Water seedlings, prepare potting mix, and tidy shared tools at a community garden in Barangay Central. Bring a water bottle and clothes you can get dirty.'
  },
  {
    employer: 'Mati Poblacion Bakehouse', title: 'Bakery Counter Helper', category: 'Food & Service',
    payType: 'daily', pay: 740, schedule: 'Wednesday to Friday, 8 AM to 2 PM',
    place: 'Central',
    description: 'Pack bread orders, replenish the display trays, and hand over prepaid pickups at a bakery in Barangay Central. Familiarity with a cash register is helpful, and the team can show you how to use ours.'
  }
];

function placeFields(place) {
  return [place.name, place.barangay, place.purok, place.latitude, place.longitude, place.precision];
}

function saveJobPlace(db, jobId, place) {
  return db.run(`
    INSERT INTO job_places (job_id, place_name, barangay, purok, latitude, longitude, pin_type)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `, jobId, ...placeFields(place));
}

async function seedDatabase(db) {
  const [city] = locations;
  const addEmployer = `
    INSERT INTO users (name, email, role, education, location, status, created_at)
    VALUES (?, ?, 'employer', 'College', ?, 'approved', ?)
  `;
  const findJob = 'SELECT id FROM jobs WHERE employer_id = ? ORDER BY id LIMIT 1';
  const addJob = `
    INSERT INTO jobs (employer_id, title, category, location, pay_type, pay, description, schedule, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;
  const updateJob = `
    UPDATE jobs SET title = ?, category = ?, location = ?, pay_type = ?, pay = ?, description = ?, schedule = ?
    WHERE id = ?
  `;

  await db.transaction(async tx => {
    await tx.lock('seed');
    const startedAt = Date.now();
    for (const [index, job] of sampleJobs.entries()) {
      const date = new Date(startedAt - index * 6 * 3600000).toISOString();
      const email = `sample-employer-${index + 1}@example.invalid`;
      await tx.lock(`user:${email}`);
      const employer = await tx.get('SELECT id, password, role FROM users WHERE email = ?', email);
      if (employer && (employer.password !== null || employer.role !== 'employer')) continue;
      const employerId = employer?.id ?? await tx.insert(addEmployer, [job.employer, email, city, date]);
      if (employer) {
        await tx.run('UPDATE users SET name = ?, location = ? WHERE id = ?', job.employer, city, employerId);
      }

      const existing = await tx.get(findJob, employerId);
      const fields = [job.title, job.category, city, job.payType, job.pay, job.description, job.schedule];
      if (existing) await tx.run(updateJob, ...fields, existing.id);
      const jobId = existing?.id ?? await tx.insert(addJob, [employerId, ...fields, date]);
      const catalogPlace = findPlace(job.place);
      const place = { ...catalogPlace, precision: job.precision ?? catalogPlace.precision };
      if (await tx.get('SELECT job_id FROM job_places WHERE job_id = ?', jobId)) {
        await tx.run(`
          UPDATE job_places SET place_name = ?, barangay = ?, purok = ?, latitude = ?, longitude = ?, pin_type = ?
          WHERE job_id = ?
        `, ...placeFields(place), jobId);
      } else {
        await saveJobPlace(tx, jobId, place);
      }
    }
  });
}

module.exports = { categories, locations, education, seedDatabase, saveJobPlace };
