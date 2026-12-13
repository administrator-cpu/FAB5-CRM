import React, { useEffect, useState } from "react"; // Removed useState, we don't need it anymore!
import { Link, useNavigate, useParams } from "react-router-dom";
import { MdMoreTime } from "react-icons/md";
import { InputUnit } from "../Utils/InputUnit";
import { useCustomer } from "../../Context/CustomerContext";
import { useAuth } from "../../Context/AuthContext";
import { useConnection } from "../../Context/ConnectionContext";

function Extend({ info }) {
  const { id, cid } = useParams();
  const navigate = useNavigate();
  const { extension, getCustomerById } = useCustomer();
  const { user } = useAuth();
  const [saving, setSaving] = useState(false);
  const {
    getConnectionById,
    singleConnectionData,
  } = useConnection();

  const [data, setData] = useState(singleConnectionData);



  useEffect(() => {
    setData(singleConnectionData);
  }, [singleConnectionData]);

  useEffect(() => {
    if (cid) getConnectionById(cid);
  }, [cid]);

  const today = new Date(data?.terminationDetails?.finalDate);
  const thirtyDaysInMs = 30 * 24 * 60 * 60 * 1000;
  const futureDate = new Date(today.getTime() + thirtyDaysInMs);
  const fixedDate = futureDate.toISOString().split('T')[0];


  const handleSubmit = async (e) => {
    e.preventDefault();
    setSaving(true);
    const result = await extension(cid, { newDate: fixedDate });
    setSaving(false);
    if (!result) return;
    navigate(`/customer/${id}`);
    getCustomerById(id);
  };

  return (
    <section className="h-full mt-[10vh] w-full flex justify-center relative items-center">
      <div className="rounded-lg md:w-[40%] border shadow-[#b1b1ff9a] shadow-xl border-[#88888818] p-4 flex flex-col gap-3 items-start">
        <h3 className="p-3 rounded-lg text-2xl text-blue-600 bg-[#c8c8ff38]">
          <MdMoreTime />
        </h3>
        <div className="w-full">
          <h4 className="font-semibold">Extend duration by 30 days? (Fixed)</h4>

          <form
            onSubmit={handleSubmit}
            className="w-full flex flex-col gap-3 mt-2"
          >
            <InputUnit
              type="date"
              name="newDate"
              label="Only 2 attempts allowed"
              value={fixedDate}
              readOnly={true}
            />

            <div className="w-full flex gap-2 justify-end py-3">
              <Link
                to={`/customer/${id}`}
                className="px-5 rounded-md p-1 border border-zinc-400"
              >
                Cancel
              </Link>
              <button type="submit" disabled={saving} className="disabled:opacity-50 px-5 rounded-md p-1 border bg-blue-600 text-white border-blue-400 hover:bg-blue-800">
                {user?.role === "admin" ? "Confirm Extension" : "Send for Admin Approval"}
              </button>
            </div>
          </form>
        </div>
      </div>
    </section>
  );
}

export default Extend;